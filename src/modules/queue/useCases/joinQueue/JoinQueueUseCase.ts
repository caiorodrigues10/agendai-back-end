import { joinQueueRepository } from "@/modules/queue/infra/persistence/joinQueueRepository";
import { inject, injectable } from "tsyringe";
import { randomUUID } from "node:crypto";
import { fitsAreaHours, SERVICE_AREA_LABELS } from "@/modules/barbershops/utils/serviceAreas";
import { minutesInTimeZone, weekdayInTimeZone } from "@/modules/barbershops/utils/shopOpenState";
import { IQueueRepository } from "../../repositories/IQueueRepository";
import { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";
import { IJoinQueueDTO } from "../../dtos/IJoinQueueDTO";
import { IQueueItemResponseDTO } from "../../dtos/IQueueItemResponseDTO";
import { AppError } from "@/shared/errors/AppError";
import { assertPublicShopOperationalAccess } from "@/shared/utils/assertPublicShopOperationalAccess";
import { assertOperationEnabled } from "@/shared/utils/assertOperationEnabled";

import { notifyCustomerJoinedQueue } from "../notifyQueuePositionUpdates/NotifyQueuePositionUpdatesUseCase";
import { ISalonClientRepository } from "@/modules/clients/repositories/ISalonClientRepository";
import { computeIdentityKey } from "../../utils/identityKey";
import { isPlaceholderWhatsApp } from "../../utils/queueDuplicate";
import { publishRealtime } from "@/shared/services/realtimeService";
import { resolvePetSnapshot } from "@/modules/clients/utils/resolvePetSnapshot";
import { loadAddonSelection } from "@/modules/appointments/utils/addonSelection";
import { prisma } from "@/libs/prismaClient";
import { withShopContext } from "@/shared/utils/withShopContext";

@injectable()
export class JoinQueueUseCase {
  constructor(
    @inject("QueueRepository")
    private queueRepository: IQueueRepository,
    @inject("BarbershopRepository")
    private barbershopRepository: IBarbershopRepository,
    @inject("SalonClientRepository")
    private salonClients?: ISalonClientRepository
  ) {}

  async execute(data: IJoinQueueDTO): Promise<IQueueItemResponseDTO> {
    await assertPublicShopOperationalAccess(data.barbershopId);
    await assertOperationEnabled(data.barbershopId, "queue");

    // Aberto na mão pelo dono vale mais que o horário cadastrado.
    let followsClock = false;
    if (!data.addedByStaff) {
      const { getShopOpenState } = await import("@/modules/barbershops/utils/getShopOpenState");
      const state = await getShopOpenState(data.barbershopId);
      if (!state.open) {
        throw new AppError(
          state.reason === "MANUAL_MODE_NOT_OPENED"
            ? "O salão ainda não abriu hoje"
            : "Salão fechado no momento",
          403
        );
      }
      if (state.queueClosed) {
        throw new AppError("Fila encerrada por hoje", 403);
      }
      followsClock = state.reason !== "MANUAL_OPEN";
    }

    const service = await joinQueueRepository.findService(data.serviceId, data.barbershopId);
    if (!service) {
      throw new AppError("Serviço inválido para este estabelecimento", 400);
    }

    if (followsClock && service.area) {
      const [rows, shop] = await joinQueueRepository.findAreaHours(data.barbershopId, service.area);
      const zone = shop?.timezone || "America/Sao_Paulo";
      const now = new Date();
      if (!fitsAreaHours(rows, weekdayInTimeZone(now, zone), minutesInTimeZone(now, zone), 1)) {
        throw new AppError(
          `${SERVICE_AREA_LABELS[service.area]} não está atendendo neste horário`,
          403
        );
      }
    }

    // Snapshot do pet (MVP petshop): valida no tenant e grava o nome do banco.
    const pet = await resolvePetSnapshot(data.barbershopId, data.petId);

    const addons = data.addonIds?.length
      ? (
          await withShopContext(undefined, data.barbershopId, () =>
            loadAddonSelection(prisma, data.barbershopId, data.serviceId, data.addonIds!, !data.addedByStaff)
          )
        ).map(({ addonId, name, unitPrice, durationMinutes }) => ({ addonId, name, unitPrice, durationMinutes }))
      : undefined;

    const whatsappDigits = data.whatsapp.replace(/\D/g, "");
    const customerId = data.customerId ?? randomUUID();
    const activeIdentityKey = computeIdentityKey(data.whatsapp, data.customerName, customerId);

    const existingByCustomer = await this.queueRepository.findActiveDuplicate(
      data.barbershopId,
      customerId,
      whatsappDigits,
      data.customerName
    );
    if (existingByCustomer) {
      throw new AppError("Você já está na fila", 409);
    }

    const existingByKey = await joinQueueRepository.findQueueItemForExistingByKey(
      data.barbershopId,
      activeIdentityKey
    );
    if (existingByKey) {
      throw new AppError("Pessoa já está na fila", 409);
    }

    let item: IQueueItemResponseDTO;
    try {
      item = await this.queueRepository.create({
        ...data,
        customerId,
        activeIdentityKey,
        addedByStaff: data.addedByStaff ?? false,
        petId: pet.petId,
        petName: pet.petName,
        addons,
      });
    } catch (error: unknown) {
      if (
        error instanceof Object &&
        "code" in error &&
        (error as { code: string }).code === "P2002"
      ) {
        throw new AppError("Pessoa já está na fila", 409);
      }
      throw error;
    }

    try {
      // Dependente sem telefone próprio fica no cadastro do responsável.
      const responsible = data.responsibleQueueItemId
        ? await this.queueRepository.findById(data.responsibleQueueItemId)
        : null;
      const sharesContact =
        responsible?.clientId &&
        (isPlaceholderWhatsApp(item.whatsapp) || item.whatsapp === responsible.whatsapp);
      const client = sharesContact
        ? { id: responsible.clientId! }
        : await this.salonClients?.upsertFromVisit(
            item.barbershopId,
            item.customerName,
            item.whatsapp
          );
      if (client) await this.queueRepository.assignClient(item.id, client.id);
    } catch {
      // CRM não bloqueia entrada na fila
    }

    try {
      await notifyCustomerJoinedQueue(item, this.queueRepository, this.barbershopRepository);
    } catch {
      // notificação não bloqueia entrada na fila
    }

    publishRealtime(item.barbershopId, "queue:changed");
    return item;
  }
}
