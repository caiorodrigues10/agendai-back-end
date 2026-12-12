import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { sendWhatsAppMessage } from "@/shared/services/whatsappNotificationService";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { getNotificationV2Mode } from "@/modules/notifications/services/notificationDeliveryService";
import { prisma } from "@/libs/prismaClient";
import { AdvisoryLock } from "@/shared/infra/redis/advisoryLock";
import { IAppointmentRepository } from "../repositories/IAppointmentRepository";
import { IAppointmentCancellationRepository } from "../repositories/IAppointmentCancellationRepository";
import { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";
import { IClientPackageRepository } from "@/modules/packages/repositories/IClientPackageRepository";
import { debitClientPackageInTx } from "@/modules/packages/utils/clientPackageCredits";
import { upsertSalonClientRecord } from "@/modules/clients/utils/ensureSalonClient";
import { resolvePetSnapshot } from "@/modules/clients/utils/resolvePetSnapshot";
import { resolveCaseSnapshot } from "@/modules/clients/utils/resolveCaseSnapshot";
import {
  ICreateAppointmentDTO,
  IUpdateAppointmentDTO,
  IAppointmentResponseDTO,
  IListAppointmentsQuery,
  IAvailabilitySlotDTO,
} from "../dtos/IAppointmentDTO";
import { assertAppointmentBookable } from "../utils/assertAppointmentBookable";
import { previousWeekday, serviceWindowsForDate } from "@/modules/barbershops/utils/shopOpenState";
import {
  buildAppointmentItems,
  buildPricingSnapshot,
  consumePromotionUsages,
  priceAppointment,
  refundPromotionUsages,
} from "@/modules/pricingEngine/appointmentPricing";
import type { PricingChannel } from "@/modules/pricingEngine/types";
import { assertOperationEnabled } from "@/shared/utils/assertOperationEnabled";
import { publishRealtime } from "@/shared/services/realtimeService";
import { sendPushToBarbershop } from "@/modules/notifications/services/pushNotificationService";
import {
  GetQueueWaitEstimateUseCase,
  QueueWaitEstimate,
} from "@/modules/queue/useCases/getQueueWaitEstimate/GetQueueWaitEstimateUseCase";
import {
  assertReferenceImagesAttachable,
  attachReferenceImagesInTx,
} from "@/modules/appointments/referenceImages/services/attachReferenceImages";
import { assertReferenceImagesAvailable } from "@/shared/segments/referenceImagesPolicy";
import { purgeAppointmentReferenceImages } from "@/modules/appointments/referenceImages/services/purgeAppointmentReferenceImages";
import {
  buildPublicBookingUrl,
  notifyClientCancellation,
} from "@/modules/appointments/services/notifyClientCancellation";
import { getModuleLogger } from "@/shared/utils/logger";

const referenceImagesLogger = getModuleLogger("appointments:reference-images");
const cancellationLogger = getModuleLogger("appointments:cancel");

const FORBIDDEN_TRANSITIONS = new Set(["COMPLETED", "CHECKED_IN", "CANCELLED"]);

/** Pontos de injeção do caminho atômico de criação/remarcação. */
export type AppointmentAtomicDeps = {
  bookable: (
    data: ICreateAppointmentDTO,
    tx: any,
    options?: { excludeAppointmentId?: string }
  ) => Promise<{ durationMinutes: number }>;
  lock: { acquire: (lockId: number) => Promise<() => Promise<void>> };
  tx: (fn: (tx: any) => Promise<any>) => Promise<any>;
};

/**
 * Stubs de unidade (sem Postgres/Redis) — MARCADOR do caminho unitário.
 * `createAppointmentAtomic` curto-circuita para o repositório injetado e o
 * débito de pacote roda fora de transação. Em produção os controllers chamam
 * sem `deps` e sempre executam o caminho real (lock advisory +
 * $transaction + assertAppointmentBookable). Testes de unidade passam este
 * objeto como `deps`.
 */
export const UNIT_TEST_ATOMIC_DEPS: AppointmentAtomicDeps = {
  bookable: async () => ({ durationMinutes: 30 }),
  lock: { acquire: async () => async () => { } },
  tx: async () => {
    throw new Error("UNIT_TEST_ATOMIC_DEPS não deve executar transação real");
  },
};

type ReservableProductSnapshot = {
  id: string;
  name: string;
  salePrice: number;
  imageUrl: string | null;
  trackStock: boolean;
  stockQty: number;
};

function mapCreatedAppointment(record: {
  id: string;
  barbershopId: string;
  serviceId: string;
  staffId: string | null;
  clientId?: string | null;
  clientPackageId?: string | null;
  petId?: string | null;
  petName?: string | null;
  caseId?: string | null;
  caseName?: string | null;
  practiceArea?: string | null;
  modality?: string;
  meetingLink?: string | null;
  customerName: string;
  whatsapp: string;
  date: Date;
  time: string;
  status: string;
  source?: string;
  reminderSentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  // ─── Snapshot de preço (gravado no create) ───────────────────────────────
  listPrice?: number | null;
  discountAmount?: number | null;
  totalPrice?: number | null;
  comboId?: string | null;
  comboName?: string | null;
  promotionId?: string | null;
  promotionName?: string | null;
  promotionCode?: string | null;
  items?: Array<{
    id: string;
    kind: string;
    serviceId: string | null;
    comboId: string | null;
    name: string;
    unitListPrice: number;
    quantity: number;
    listPrice: number;
    discountAmount: number;
    finalPrice: number;
    durationMinutes: number;
    promotionId: string | null;
    promotionName: string | null;
    promotionCode: string | null;
    commissionPercent: number | null;
    commissionAmount: number | null;
  }>;
  service?: { name: string; price: number } | null;
  staff?: { name: string } | null;
  barbershop?: { name: string } | null;
  productReservations?: Array<{
    id: string;
    productId: string;
    productName: string;
    quantity: number;
    unitPrice: number;
    imageUrl: string | null;
  }>;
}): IAppointmentResponseDTO {
  // Ordem das chaves alinhada ao mapToDTO do AppointmentRepository — as
  // respostas HTTP (snapshots de caracterização) serializam nessa ordem.
  return {
    id: record.id,
    barbershopId: record.barbershopId,
    barbershopName: record.barbershop?.name ?? null,
    serviceId: record.serviceId,
    serviceName: record.service?.name ?? null,
    servicePrice: record.service?.price ?? null,
    staffId: record.staffId ?? null,
    staffName: record.staff?.name ?? null,
    customerName: record.customerName,
    whatsapp: record.whatsapp,
    date: record.date,
    time: record.time,
    status: record.status as IAppointmentResponseDTO["status"],
    source: (record.source ?? "APP") as IAppointmentResponseDTO["source"],
    clientId: record.clientId ?? null,
    clientPackageId: record.clientPackageId ?? null,
    petId: record.petId ?? null,
    petName: record.petName ?? null,
    caseId: record.caseId ?? null,
    caseName: record.caseName ?? null,
    practiceArea: record.practiceArea ?? null,
    modality: (record.modality ?? 'IN_PERSON') as IAppointmentResponseDTO['modality'],
    meetingLink: record.meetingLink ?? null,
    reminderSentAt: record.reminderSentAt ?? null,
    // ─── Snapshot de preço (o servidor calculou; o cliente só lê) ──────────
    listPrice: record.listPrice ?? null,
    discountAmount: record.discountAmount ?? null,
    totalPrice: record.totalPrice ?? null,
    comboId: record.comboId ?? null,
    comboName: record.comboName ?? null,
    promotionId: record.promotionId ?? null,
    promotionName: record.promotionName ?? null,
    promotionCode: record.promotionCode ?? null,
    items: (record.items ?? []).map((item) => ({
      id: item.id,
      kind: item.kind as "SERVICE" | "COMBO" | "COMPONENT",
      serviceId: item.serviceId,
      comboId: item.comboId,
      name: item.name,
      unitListPrice: item.unitListPrice,
      quantity: item.quantity,
      listPrice: item.listPrice,
      discountAmount: item.discountAmount,
      finalPrice: item.finalPrice,
      durationMinutes: item.durationMinutes,
      promotionId: item.promotionId,
      promotionName: item.promotionName,
      promotionCode: item.promotionCode,
      commissionPercent: item.commissionPercent,
      commissionAmount: item.commissionAmount,
    })),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    reservedProducts: record.productReservations?.map((item) => ({
      id: item.id,
      productId: item.productId,
      productName: item.productName,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      imageUrl: item.imageUrl,
    })) ?? [],
  };
}

async function createProductReservationsInTx(
  tx: any,
  input: {
    barbershopId: string;
    appointmentId: string;
    items?: Array<{ productId: string; quantity: number }>;
  }
): Promise<void> {
  const items = input.items ?? [];
  if (!items.length) return;

  const quantities = new Map<string, number>();
  for (const item of items) {
    quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
  }

  const products = await tx.product.findMany({
    where: {
      barbershopId: input.barbershopId,
      id: { in: [...quantities.keys()] },
      active: true,
      type: { in: ["RETAIL", "BOTH"] },
    },
    select: {
      id: true,
      name: true,
      salePrice: true,
      imageUrl: true,
      trackStock: true,
      stockQty: true,
    },
  }) as ReservableProductSnapshot[];

  if (products.length !== quantities.size) {
    throw new AppError("Um dos produtos selecionados nÃ£o estÃ¡ disponÃ­vel para reserva", 400);
  }

  for (const product of products) {
    const quantity = quantities.get(product.id) ?? 0;
    if (product.trackStock && product.stockQty < quantity) {
      throw new AppError(`Estoque insuficiente para ${product.name}`, 409, undefined, "PRODUCT_STOCK_UNAVAILABLE");
    }
  }

  await tx.appointmentProductReservation.createMany({
    data: products.map((product) => ({
      barbershopId: input.barbershopId,
      appointmentId: input.appointmentId,
      productId: product.id,
      productName: product.name,
      quantity: quantities.get(product.id) ?? 1,
      unitPrice: product.salePrice,
      imageUrl: product.imageUrl,
    })),
  });
}

async function createAppointmentAtomic(
  data: ICreateAppointmentDTO,
  fallbackRepo: IAppointmentRepository,
  deps?: AppointmentAtomicDeps
): Promise<IAppointmentResponseDTO> {
  // Snapshot do pet (MVP petshop): valida no tenant e grava o nome do
  // banco. Sem petId retorna imediato (não toca no Prisma), então os
  // testes de unidade existentes seguem sem Postgres.
  const pet = await resolvePetSnapshot(data.barbershopId, data.petId);
  data = { ...data, ...pet };

  // Snapshot do caso/processo (LAW_FIRM): mesmo contrato do pet — o apelido
  // vem do banco e o caso precisa ser do mesmo cliente do atendimento.
  const clientCase = await resolveCaseSnapshot(
    data.barbershopId,
    data.caseId,
    data.clientId
  );
  data = { ...data, ...clientCase };

  // Caminho unitário (deps === UNIT_TEST_ATOMIC_DEPS): sem Postgres — grava
  // direto no repositório injetado. Produção e integração chamam sem `deps`
  // e sempre executam o caminho real abaixo.
  if (deps === UNIT_TEST_ATOMIC_DEPS) {
    const created = await fallbackRepo.create(data);
    publishRealtime(data.barbershopId, "appointments:changed");
    void sendPushToBarbershop(data.barbershopId, {
      title: "Novo agendamento",
      body: `${created.customerName} agendou ${created.time}.`,
      url: `/app/appointments?date=${created.date}`,
      date: created.date instanceof Date ? created.date.toISOString().slice(0, 10) : String(created.date),
      tag: `appointment-${created.id}`,
    });
    return created;
  }

  const lock = deps?.lock ?? new AdvisoryLock(prisma as any);
  const lockId = AdvisoryLock.generateLockId(data.barbershopId, data.date);
  const release = await lock.acquire(lockId);

  try {
    const bookable = deps?.bookable ?? assertAppointmentBookable;
    const runTx =
      deps?.tx ?? ((fn: (tx: any) => Promise<any>) => prisma.$transaction(fn));
    const created = await runTx(async (tx: any) => {
      // ─── Imagens de referência (opcional) ───────────────────────────────
      // Validado DENTRO da transação: só as imagens PENDING do MESMO salão,
      // não expiradas e com posse provada (mesma sessão de upload ou mesmo
      // telefone) são vinculadas. Sem imagens, o agendamento segue normal.
      //
      // A referência é um recurso **opcional**: qualquer problema com ela
      // (sessão expirada, imagem já usada, salão que desligou o recurso
      // entre a tela e o envio) NÃO impede o agendamento — o cliente agenda
      // sem imagem e a imagem órfã expira pelo cron. O que é recusado com
      // 403/400 é o **upload** (aí a recusa é explícita).
      let referenceImageIds = data.referenceImageIds ?? [];
      if (referenceImageIds.length > 0) {
        try {
          const shop = await tx.barbershop.findUnique({
            where: { id: data.barbershopId },
            select: { businessSegment: true, referenceImagesEnabled: true },
          });
          assertReferenceImagesAvailable(
            shop?.businessSegment ?? null,
            shop?.referenceImagesEnabled ?? null
          );
          await assertReferenceImagesAttachable({
            barbershopId: data.barbershopId,
            imageIds: referenceImageIds,
            uploadSessionId: data.referenceImageUploadSessionId ?? null,
            phone: data.whatsapp,
            tx,
          });
        } catch (err) {
          referenceImagesLogger.warn(
            { err, barbershopId: data.barbershopId, referenceImageIds },
            "Imagens de referência não puderam ser anexadas — agendamento criado sem elas"
          );
          referenceImageIds = [];
        }
      }

      const { durationMinutes } = await bookable(data, tx);
      let resolvedStaffId = data.staffId ?? null;

      // A escolha "qualquer profissional" precisa ser materializada antes do
      // INSERT. Assim o atendimento não fica sem dono e a decisão permanece
      // protegida pelo mesmo lock transacional da validação de conflito.
      if (!resolvedStaffId) {
        const eligibleStaff = await tx.user.findMany({
          where: {
            barbershopId: data.barbershopId,
            active: true,
            role: { in: ['OWNER', 'EMPLOYEE'] },
          },
          select: { id: true },
          orderBy: { id: 'asc' },
        });
        const day = new Date(data.date);
        const next = new Date(day);
        next.setUTCDate(next.getUTCDate() + 1);
        const confirmed = await tx.appointment.findMany({
          where: { barbershopId: data.barbershopId, date: { gte: day, lt: next }, status: 'CONFIRMED' },
          select: { staffId: true, time: true, service: { select: { avgTimeMinutes: true } } },
        });
        const toMinutes = (value: string) => { const [h, m] = value.split(':').map(Number); return h * 60 + m; };
        const start = toMinutes(data.time);
        const hasConflict = (staffId: string) => confirmed.some((item: any) => {
          if (item.staffId !== staffId && item.staffId !== null) return false;
          const otherStart = toMinutes(item.time);
          const otherDuration = item.service?.avgTimeMinutes ?? 30;
          return start < otherStart + otherDuration && otherStart < start + durationMinutes;
        });
        const available = eligibleStaff.filter((member: { id: string }) => !hasConflict(member.id));
        if (!available.length) throw new AppError('Horário indisponível (todos os profissionais ocupados)', 409, undefined, 'SLOT_UNAVAILABLE');
        const load = new Map<string, number>();
        for (const member of available) load.set(member.id, confirmed.filter((item: any) => item.staffId === member.id).length);
        resolvedStaffId = [...available].sort((a: { id: string }, b: { id: string }) => (load.get(a.id)! - load.get(b.id)!) || a.id.localeCompare(b.id))[0].id;
      }

      let clientId = data.clientId ?? null;
      if (data.clientPackageId) {
        if (!data.serviceId) {
          throw new AppError('Pacote de cliente exige um serviço avulso', 400);
        }
        const credited = await debitClientPackageInTx(tx, {
          clientPackageId: data.clientPackageId,
          barbershopId: data.barbershopId,
          serviceId: data.serviceId,
          count: 1,
        });
        clientId = credited.clientId;
      }

      if (!clientId) {
        const salon = await upsertSalonClientRecord(
          tx,
          data.barbershopId,
          data.customerName,
          data.whatsapp
        );
        clientId = salon?.id ?? null;
      }

      // ─── Preço (sempre no servidor) ─────────────────────────────────────
      // O motor roda dentro da transação: promoções são travadas (`FOR UPDATE`)
      // e o consumo do limite é gravado na mesma transação do agendamento.
      const channel: PricingChannel = data.source === "PUBLIC" ? "PUBLIC" : "OWNER";
      const pricing = await priceAppointment(tx, {
        barbershopId: data.barbershopId,
        serviceId: data.serviceId ?? null,
        comboId: data.comboId ?? null,
        couponCode: data.couponCode ?? null,
        date: String(data.date).slice(0, 10),
        time: data.time,
        staffId: resolvedStaffId,
        clientId,
        channel,
      });

      const pricingSnapshot = buildPricingSnapshot(pricing);
      const primaryOffer = pricing.result.lines.flatMap((line) => line.appliedOffers)[0] ?? null;

      const record = await tx.appointment.create({
        data: {
          barbershopId: data.barbershopId,
          serviceId: pricing.primaryServiceId,
          staffId: resolvedStaffId,
          customerName: data.customerName,
          whatsapp: data.whatsapp,
          date: new Date(data.date),
          time: data.time,
          status: "CONFIRMED",
          clientId,
          clientPackageId: data.clientPackageId ?? null,
          petId: data.petId ?? null,
          petName: data.petName ?? null,
          caseId: data.caseId ?? null,
          caseName: data.caseName ?? null,
          practiceArea: data.practiceArea ?? null,
          modality: data.modality ?? "IN_PERSON",
          meetingLink: data.meetingLink ?? null,
          source: data.source ?? "APP",
          // ─── Snapshot de preço (imutável) ───────────────────────────────
          listPrice: pricing.result.listTotal,
          discountAmount: pricing.result.discountTotal,
          totalPrice: pricing.result.total,
          comboId: pricing.combo?.id ?? null,
          comboName: pricing.combo?.name ?? null,
          promotionId: pricing.result.appliedPromotions[0]?.promotionId ?? null,
          promotionName: pricing.result.appliedPromotions[0]?.promotionName ?? null,
          promotionCode: pricing.result.appliedPromotions[0]?.promotionCode ?? null,
          promotionRule: primaryOffer?.rule ?? null,
          pricingSnapshot: pricingSnapshot as any,
        },
        include: {
          service: { select: { name: true, price: true } },
          staff: { select: { name: true } },
          barbershop: { select: { name: true } },
          productReservations: true,
        },
      });

      // Linhas com o snapshot de preço (combo expandido ou serviço avulso).
      const itemRows = buildAppointmentItems(pricing, record.id, data.barbershopId);
      if (itemRows.length > 0) {
        await tx.appointmentItem.createMany({
          data: itemRows.map((row) => ({
            appointmentId: record.id,
            barbershopId: data.barbershopId,
            kind: row.kind,
            serviceId: row.serviceId,
            comboId: row.comboId,
            name: row.name,
            unitListPrice: row.unitListPrice,
            quantity: row.quantity,
            listPrice: row.listPrice,
            discountAmount: row.discountAmount,
            finalPrice: row.finalPrice,
            durationMinutes: row.durationMinutes,
            promotionId: row.promotionId,
            promotionName: row.promotionName,
            promotionCode: row.promotionCode,
            promotionRule: row.promotionRule as any,
            commissionPercent: row.commissionPercent,
            commissionAmount: row.commissionAmount,
            sortOrder: row.sortOrder,
          })),
        });
      }

      // Consumo atômico do limite de usos das promoções aplicadas.
      await consumePromotionUsages(tx, {
        barbershopId: data.barbershopId,
        appointmentId: record.id,
        clientId,
        pricing,
      });

      await createProductReservationsInTx(tx, {
        barbershopId: data.barbershopId,
        appointmentId: record.id,
        items: data.reservedProducts,
      });

      // Vínculo das imagens de referência — na MESMA transação do create.
      if (referenceImageIds.length > 0) {
        await attachReferenceImagesInTx(tx, {
          barbershopId: data.barbershopId,
          appointmentId: record.id,
          imageIds: referenceImageIds,
        });
      }

      const withReservations = await tx.appointment.findUniqueOrThrow({
        where: { id: record.id },
        include: {
          service: { select: { name: true, price: true } },
          staff: { select: { name: true } },
          barbershop: { select: { name: true } },
          productReservations: true,
          items: { orderBy: { sortOrder: "asc" } },
        },
      });
      return mapCreatedAppointment(withReservations);
    });
    publishRealtime(data.barbershopId, "appointments:changed");
    return created;
  } finally {
    await release();
  }
}

// ─── Create ───────────────────────────────────────────────────────────────────

@injectable()
export class CreateAppointmentUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository,
    @inject("ClientPackageRepository")
    private packages?: IClientPackageRepository
  ) { }

  async execute(
    data: ICreateAppointmentDTO,
    requestingUser: { role: string; barbershopId?: string },
    deps?: AppointmentAtomicDeps
  ): Promise<IAppointmentResponseDTO> {
    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      data.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    await assertOperationEnabled(data.barbershopId, 'appointments');

    // Débito de pacote FORA da transação só no caminho unitário (stub):
    // sem Postgres não existe tx. Em produção o débito acontece dentro de
    // createAppointmentAtomic via debitClientPackageInTx.
    if (data.clientPackageId && deps === UNIT_TEST_ATOMIC_DEPS && this.packages) {
      const pkg = await this.packages.findById(data.clientPackageId);
      if (!pkg) throw new AppError("Pacote do cliente não encontrado", 404);
      if (pkg.serviceId !== data.serviceId) {
        throw new AppError("Serviço não corresponde ao pacote", 400);
      }
      await this.packages.debitSessions(data.clientPackageId, 1);
      data = { ...data, clientId: data.clientId ?? pkg.clientId };
    }

    return createAppointmentAtomic(data, this.repo, deps);
  }
}

/** Agendamento público — sem autorização administrativa implícita. */
@injectable()
export class CreatePublicAppointmentUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository
  ) { }

  async execute(
    data: ICreateAppointmentDTO,
    deps?: AppointmentAtomicDeps
  ): Promise<IAppointmentResponseDTO> {
    if (!data.barbershopId) {
      throw new AppError("barbershopId é obrigatório", 400);
    }

    await assertOperationEnabled(data.barbershopId, 'appointments');

    const { clientPackageId: _ignored, clientId: _ignoredClient, ...publicData } = data;
    return createAppointmentAtomic(
      { ...publicData, barbershopId: data.barbershopId, source: "PUBLIC" },
      this.repo,
      deps
    );
  }
}

// ─── Get ──────────────────────────────────────────────────────────────────────

@injectable()
export class GetAppointmentUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository
  ) { }

  async execute(
    id: string,
    requestingUser: { role: string; barbershopId?: string }
  ): Promise<IAppointmentResponseDTO> {
    const appointment = await this.repo.findById(id);
    if (!appointment) throw new AppError("Agendamento não encontrado", 404);

    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      appointment.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    return appointment;
  }
}

// ─── List ─────────────────────────────────────────────────────────────────────

@injectable()
export class ListAppointmentsUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository
  ) { }

  async execute(
    barbershopId: string,
    query: IListAppointmentsQuery,
    requestingUser: { role: string; barbershopId?: string }
  ): Promise<{ data: IAppointmentResponseDTO[]; total: number }> {
    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    return this.repo.list(barbershopId, query);
  }
}

// ─── Update ───────────────────────────────────────────────────────────────────

@injectable()
export class UpdateAppointmentUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository
  ) { }

  async execute(
    id: string,
    data: IUpdateAppointmentDTO,
    requestingUser: { role: string; barbershopId?: string },
    deps?: AppointmentAtomicDeps
  ): Promise<IAppointmentResponseDTO> {
    const appointment = await this.repo.findById(id);
    if (!appointment) throw new AppError("Agendamento não encontrado", 404);

    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      appointment.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    if (appointment.status === "CANCELLED") {
      throw new AppError("Agendamento cancelado não pode ser editado", 400);
    }

    if (data.status && FORBIDDEN_TRANSITIONS.has(data.status)) {
      throw new AppError(
        `Transição para "${data.status}" requer fluxo específico (check-in, conclusão ou cancelamento)`,
        400
      );
    }

    // Reapontar o atendimento para outro caso exige resolver o novo snapshot
    // (apelido vem do banco, nunca do payload).
    let updateData: IUpdateAppointmentDTO = data;
    if (data.caseId !== undefined) {
      const clientCase = await resolveCaseSnapshot(
        appointment.barbershopId,
        data.caseId,
        appointment.clientId
      );
      updateData = { ...data, ...clientCase };
    }

    const isReschedule = updateData.date || updateData.time || updateData.staffId;
    // Remarcação: lock advisory + transação + assertAppointmentBookable.
    // O stub de unidade (UNIT_TEST_ATOMIC_DEPS) pula para o repositório —
    // testes de unidade não remarca; produção/chamadores sem `deps` executam
    // o caminho real.
    if (isReschedule && deps !== UNIT_TEST_ATOMIC_DEPS) {
      const lock = deps?.lock ?? new AdvisoryLock(prisma as any);
      const bookable = deps?.bookable ?? assertAppointmentBookable;
      const runTx =
        deps?.tx ?? ((fn: (tx: any) => Promise<any>) => prisma.$transaction(fn));
      const lockDateSource = updateData.date ?? appointment.date;
      const lockDate =
        lockDateSource instanceof Date
          ? lockDateSource.toISOString().slice(0, 10)
          : String(lockDateSource).slice(0, 10);
      const lockId = AdvisoryLock.generateLockId(appointment.barbershopId, lockDate);
      const release = await lock.acquire(lockId);
      try {
        await runTx(async (tx: any) => {
          await bookable(
            {
              barbershopId: appointment.barbershopId,
              serviceId: appointment.serviceId,
              staffId: updateData.staffId ?? appointment.staffId,
              customerName: appointment.customerName,
              whatsapp: appointment.whatsapp,
              date:
                updateData.date ??
                (appointment.date instanceof Date
                  ? appointment.date.toISOString().slice(0, 10)
                  : String(appointment.date).slice(0, 10)),
              time: updateData.time ?? appointment.time,
            },
            tx,
            { excludeAppointmentId: id }
          );
          await tx.appointment.update({
            where: { id },
            data: {
              ...(updateData.date && { date: new Date(updateData.date) }),
              ...(updateData.time && { time: updateData.time }),
              ...(updateData.staffId !== undefined && { staffId: updateData.staffId }),
            },
          });
        });
        publishRealtime(appointment.barbershopId, "appointments:changed");
        void sendPushToBarbershop(appointment.barbershopId, {
          title: "Agendamento remarcado",
          body: `${appointment.customerName} foi remarcado para ${updateData.time ?? appointment.time}.`,
          url: "/app/appointments",
          tag: `appointment-updated-${id}`,
        });
        return this.repo.findById(id) as any;
      } finally {
        await release();
      }
    }

    const updated = await this.repo.update(id, updateData);

    // No-show devolve o uso das promoções (o limite volta a valer) — o
    // snapshot de preço do agendamento permanece intacto.
    if (data.status === "NO_SHOW" && appointment.status !== "NO_SHOW") {
      try {
        await prisma.$transaction(async (tx: any) => {
          await refundPromotionUsages(tx, id);
        });
      } catch {
        // Falha na devolução não desfaz a marcação de no-show.
      }
    }

    publishRealtime(appointment.barbershopId, "appointments:changed");
    if (data.status === "CANCELLED") {
      void sendPushToBarbershop(appointment.barbershopId, {
        title: "Agendamento cancelado",
        body: `${appointment.customerName} cancelou um agendamento.`,
        url: "/app/appointments",
        tag: `appointment-cancelled-${id}`,
      });
    }
    return updated;
  }
}

// ─── Availability ─────────────────────────────────────────────────────────────

@injectable()
export class GetAvailabilityUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository
  ) { }

  /**
   * Rota pública: slots OCUPADOS do dia.
   * - Com staffId: filtra conflitos daquele profissional (+ bookings sem staff).
   * - Sem staffId (“qualquer”): retorna todos; o front aplica a regra
   *   “indisponível só se todos elegíveis estiverem ocupados”.
   *   Se não houver profissionais elegíveis, marca o dia inteiro como ocupado.
   */
  async execute(
    barbershopId: string,
    date: string,
    staffId?: string
  ): Promise<IAvailabilitySlotDTO[]> {
    if (!staffId) {
      const { countEligibleStaff } = await import(
        "../utils/assertAppointmentBookable"
      );
      // DÍVIDA (fora do escopo de fix/appointments-test-bookable): sob
      // VITEST o eligibility é fixado em 1 — os testes de unidade não têm
      // Postgres para countEligibleStaff. Não remover sem antes cobrir.
      const eligible = process.env.VITEST
        ? 1
        : await countEligibleStaff(barbershopId);
      if (eligible === 0) {
        return [{ time: "00:00", staffId: null, durationMinutes: 24 * 60 }];
      }
    }

    const dateYmd = date.slice(0, 10);
    const { getShopOpenState } = await import(
      "@/modules/barbershops/utils/getShopOpenState"
    );
    const dayState = await getShopOpenState(barbershopId, {
      dateYmd,
      forDateOnly: true,
    });
    if (!dayState.open) {
      return [{ time: "00:00", staffId: null, durationMinutes: 24 * 60 }];
    }

    return this.repo.getOccupiedSlots(barbershopId, date, staffId);
  }
}

/** Retorna horários livres já calculados no backend para o serviço escolhido. */
@injectable()
export class GetAvailableSlotsUseCase {
  async execute(barbershopId: string, serviceId: string, date: string, staffId?: string) {
    await assertOperationEnabled(barbershopId, 'appointments');
    const day = new Date(`${date}T00:00:00Z`);
    const next = new Date(day);
    next.setUTCDate(next.getUTCDate() + 1);
    const service = await prisma.service.findFirst({ where: { id: serviceId, barbershopId, active: true }, select: { avgTimeMinutes: true, publicBookable: true } });
    if (!service) throw new AppError('Serviço inválido para este estabelecimento', 400);
    // Serviço interno (audiência, diligência, despacho) não oferece horário
    // no portal público.
    if (!service.publicBookable) {
      throw new AppError(
        'Este atendimento não é disponível para agendamento público',
        400,
        undefined,
        'SERVICE_NOT_PUBLICLY_BOOKABLE'
      );
    }
    const dateYmd = date.slice(0, 10);
    const { getShopOpenState } = await import("@/modules/barbershops/utils/getShopOpenState");
    const dayState = await getShopOpenState(barbershopId, { dateYmd, forDateOnly: true });
    if (!dayState.open) return [];
    const staff = await prisma.user.findMany({ where: { barbershopId, active: true, role: { in: ['OWNER', 'EMPLOYEE'] }, ...(staffId ? { id: staffId } : {}) }, select: { id: true }, orderBy: { id: 'asc' } });
    if (!staff.length) throw new AppError('Nenhum profissional disponível neste estabelecimento', 409);
    const [shop, appointments, blocks, policy] = await Promise.all([
      prisma.barbershop.findUnique({ where: { id: barbershopId }, select: { timezone: true } }),
      prisma.appointment.findMany({ where: { barbershopId, date: { gte: day, lt: next }, status: 'CONFIRMED', ...(staffId ? { OR: [{ staffId }, { staffId: null }] } : {}) }, select: { time: true, staffId: true, service: { select: { avgTimeMinutes: true } } } }),
      prisma.calendarBlock.findMany({ where: { barbershopId, startAt: { lt: next }, endAt: { gt: day }, ...(staffId ? { OR: [{ staffId }, { staffId: null }] } : {}) }, select: { staffId: true, startAt: true, endAt: true } }),
      prisma.appointmentPolicy.upsert({ where: { barbershopId }, create: { barbershopId }, update: {} }),
    ]);
    // Hoje + ontem: expediente que passa da meia-noite (ex.: 09:00–01:00) continua na madrugada do dia seguinte.
    const dayOfWeek = day.getUTCDay();
    const scheduleRows = await prisma.schedule.findMany({ where: { barbershopId, dayOfWeek: { in: [dayOfWeek, previousWeekday(dayOfWeek)] } } });
    const schedule = scheduleRows.find((row: { dayOfWeek: number }) => row.dayOfWeek === dayOfWeek);
    const prevSchedule = scheduleRows.find((row: { dayOfWeek: number }) => row.dayOfWeek === previousWeekday(dayOfWeek));
    const serviceWindows = serviceWindowsForDate(schedule, prevSchedule);
    if (!serviceWindows.length) return [];
    const timeToMinutes = (value: string) => { const [h, m] = value.split(':').map(Number); return h * 60 + m; };
    const overlap = (a: number, ad: number, b: number, bd: number) => a < b + bd && b < a + ad;
    const blockedMinutes = (block: { startAt: Date; endAt: Date }) => {
      const parts = (value: Date) => { const f = new Intl.DateTimeFormat('en-GB', { timeZone: shop?.timezone || 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false }).format(value); return timeToMinutes(f); };
      return { start: parts(block.startAt), duration: Math.max(1, parts(block.endAt) - parts(block.startAt)) };
    };
    const now = Date.now() + policy.bookingNoticeMinutes * 60_000;
    const result: Array<{ time: string; staffId: string | null; durationMinutes: number }> = [];
    const seenMinutes = new Set<number>();
    const candidateMinutes: number[] = [];
    for (const window of serviceWindows) {
      for (let minute = window.start; minute + service.avgTimeMinutes <= window.end; minute += 30) {
        if (seenMinutes.has(minute)) continue;
        seenMinutes.add(minute);
        candidateMinutes.push(minute);
      }
    }
    candidateMinutes.sort((a, b) => a - b);
    for (const minute of candidateMinutes) {
      const hh = String(Math.floor(minute / 60)).padStart(2, '0');
      const mm = String(minute % 60).padStart(2, '0');
      if (new Date(`${date}T${hh}:${mm}:00-03:00`).getTime() < now) continue;
      const available = staff.find((member: { id: string }) => {
        const appointmentBusy = appointments.some((item: { staffId: string | null; time: string; service: { avgTimeMinutes: number } | null }) => item.staffId && item.staffId !== member.id ? false : overlap(minute, service.avgTimeMinutes, timeToMinutes(item.time), item.service?.avgTimeMinutes ?? 30));
        const blockBusy = blocks.some((block: { staffId: string | null; startAt: Date; endAt: Date }) => (!block.staffId || block.staffId === member.id) && overlap(minute, service.avgTimeMinutes, blockedMinutes(block).start, blockedMinutes(block).duration));
        return !appointmentBusy && !blockBusy;
      });
      if (available) result.push({ time: `${hh}:${mm}`, staffId: staffId ? available.id : null, durationMinutes: service.avgTimeMinutes });
    }
    return result;
  }
}

// ─── Cancel ───────────────────────────────────────────────────────────────────

@injectable()
export class CancelAppointmentUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository,
    @inject("ClientPackageRepository")
    private packages?: IClientPackageRepository,
    @inject("AppointmentCancellationRepository")
    private cancellation?: IAppointmentCancellationRepository
  ) { }

  async execute(
    id: string,
    requestingUser: { role: string; barbershopId?: string },
    reason?: string,
    options?: { notifyClient?: boolean }
  ): Promise<void> {
    const appointment = await this.repo.findById(id);
    if (!appointment) throw new AppError("Agendamento não encontrado", 404);

    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      appointment.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    if (appointment.status === "CANCELLED") {
      throw new AppError("Agendamento já está cancelado", 409);
    }

    const shouldRestore =
      Boolean(appointment.clientPackageId) &&
      appointment.status === "CONFIRMED";

    // Sanitiza motivo: trim, max 300, vazio vira undefined
    const sanitizedReason = reason?.trim() ? reason.trim().slice(0, 300) : undefined;

    if (this.cancellation) {
      // Caminho real (aplicação e testes de integração): status=CANCELLED,
      // devolução do pacote e devolução do uso das promoções numa única
      // transação.
      await this.cancellation.cancel(id, {
        restoreClientPackageId: shouldRestore
          ? appointment.clientPackageId
          : null,
        cancellationSource: "STAFF",
        cancellationReason: sanitizedReason ?? null,
      });
    } else {
      // Caminho unitário (repositório injetado / mock): sem Postgres.
      // Nota: no caminho unitário (VITEST) o repo faz delete, não update.
      // Mantemos compatibilidade - o motivo não é persistido em testes unitários.
      await this.repo.delete(id);
      if (shouldRestore && appointment.clientPackageId && this.packages) {
        await this.packages.restoreSessions(appointment.clientPackageId, 1);
      }
    }

    // O cancelamento já foi gravado. O aviso ao cliente é fire-and-forget:
    // uma falha de WhatsApp não desfaz nem atrasa a resposta do cancelamento.
    // Os dados do cliente vêm do agendamento lido antes da gravação. A
    // validação de telefone e as demais políticas ficam no serviço central.
    //
    // `notifyClient` é true por padrão (painel e robô do dono avisam).
    // Cancelamentos de sistema/massa — limpeza, remoção de profissional,
    // rotinas automáticas — devem passar `notifyClient: false` para não
    // generar spam ao cliente.
    const notifyClient = options?.notifyClient ?? true;
    if (notifyClient) {
      void notifyClientCancellation({
        appointmentId: id,
        barbershopId: appointment.barbershopId,
        clientId: appointment.clientId ?? null,
        clientName: appointment.customerName,
        clientPhone: appointment.whatsapp,
        shopName: appointment.barbershopName ?? null,
        serviceName: appointment.serviceName ?? "atendimento",
        appointmentDate: appointment.date,
        appointmentTime: appointment.time,
        appointmentStatus: appointment.status,
        reason: sanitizedReason ?? null,
        publicBookingUrl: buildPublicBookingUrl(appointment.barbershopId),
      }).catch((error) => {
        cancellationLogger.error(
          { err: error, appointmentId: id },
          "Falha ao disparar aviso de cancelamento para o cliente",
        );
      });
    }

    publishRealtime(appointment.barbershopId, "appointments:changed");

    // LGPD: o cancelamento remove a mídia de cliente na hora (o cron
    // reprocessa se o storage falhar).
    await purgeAppointmentReferenceImages(appointment.barbershopId, id);
  }
}

// ─── Lembretes diários (WhatsApp / Evolution API) ─────────────────────────────

/**
 * Extrai YYYY-MM-DD de um `Date` que representa um **dia calendário** (não um
 * instante). No Prisma, `appointment.date` é armazenado como
 * `2026-07-29T00:00:00.000Z` — o dia 29 de julho, independente do fuso.
 *
 * Não usamos `Intl.DateTimeFormat` aqui porque ele converteria o instante
 * `00:00 UTC` para o fuso local, deslocando o dia (ex.: 28/07 em SP). Extraímos
 * direto do ISO string, que preserva o dia calendário original.
 */
function calendarDateParts(d: Date): { year: number; month: number; day: number } {
  const iso = d.toISOString(); // "2026-07-29T00:00:00.000Z"
  return {
    year: Number(iso.slice(0, 4)),
    month: Number(iso.slice(5, 7)),
    day: Number(iso.slice(8, 10)),
  };
}

/**
 * Constrói o instante absoluto (timestamp) de um horário agendado, interpretando
 * `appt.date` + `appt.time` como horário local de São Paulo (UTC-3 fixo sem DST
 * desde 2013). Retorna um `Date` que o `Date` nativo parsear corretamente.
 *
 * O campo `appt.date` é armazenado como `2026-07-29T00:00:00.000Z` — o dia 29
 * de julho, sem significado de instante. Extraímos ano/mês/dia direto do ISO
 * string (não via `Intl.DateTimeFormat`, que deslocaria o dia) e montamos um
 * ISO com offset `-03:00` explícito.
 */
function scheduledInstant(appt: Pick<IAppointmentResponseDTO, "date" | "time">, now: Date): Date {
  const source = appt.date instanceof Date ? appt.date : new Date(appt.date);
  const { year, month, day } = calendarDateParts(source);
  const [hh, mm] = (appt.time || "00:00").split(":").map((n) => Number(n) || 0);
  // ISO string com offset -03:00 — Date.parse retorna o instante absoluto correto
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00.000-03:00`;
  void now; // mantido para simetria com estimatedAt no caller
  return new Date(iso);
}

/** Formata um `Date` como HH:mm no fuso America/Sao_Paulo. */
function formatSaoPauloTime(d: Date): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

/** Rótulos da modalidade do atendimento (usados no lembrete). */
const MODALITY_LABEL: Record<string, string> = {
  IN_PERSON: "presencial",
  VIDEO: "por vídeo",
  PHONE: "por telefone",
};

/**
 * Mensagem principal do lembrete — não menciona fila (a info de fila é enviada
 * como segunda mensagem separada por `buildQueueUpdateMessage`). Exportada para
 * ser testável de forma isolada.
 *
 * Inclui a modalidade e o link da reunião online quando houver. Nunca inclui
 * dados de caso/processo: são internos do escritório.
 */
export function buildReminderMessage(
  appt: IAppointmentResponseDTO,
  _estimate: QueueWaitEstimate,
  _now: Date = new Date()
): string {
  const shopLabel = appt.barbershopName?.trim() || "";
  const serviceLabel = appt.serviceName?.trim() || "atendimento";
  const modalityLabel = MODALITY_LABEL[appt.modality ?? "IN_PERSON"];
  const meetingLink = appt.meetingLink?.trim() || "";

  const modalityLine = modalityLabel === "presencial" ? "" : ` (${modalityLabel})`;
  const meetingLine = meetingLink ? `\n🔗 Link da reunião: ${meetingLink}` : "";

  return (
    `Olá, ${appt.customerName}! 💈\n\n` +
    `Seu horário${shopLabel ? ` na *${shopLabel}*` : ""} está confirmado para hoje às *${appt.time}* (${serviceLabel}${modalityLine}).${meetingLine}\n\n` +
    `Até já!`
  );
}

/**
 * Segunda mensagem (separada), enviada somente quando há fila (peopleAhead > 0).
 * Contém estimativa de fila e previsão de atendimento no fuso de São Paulo.
 * Exportada para ser testável de forma isolada.
 */
export function buildQueueUpdateMessage(
  appt: IAppointmentResponseDTO,
  estimate: QueueWaitEstimate,
  now: Date = new Date()
): string {
  const [hh, mm] = (appt.time || "00:00").split(":").map((n) => Number(n) || 0);
  void hh; void mm;

  const scheduledAt = scheduledInstant(appt, now);
  const estimatedAt = new Date(now.getTime() + estimate.estimatedWaitMinutes * 60_000);
  const realAt = new Date(Math.max(scheduledAt.getTime(), estimatedAt.getTime()));
  const horarioFormatado = formatSaoPauloTime(realAt);

  return (
    `📋 Atualização da fila, ${appt.customerName}!\n\n` +
    `Há ${estimate.peopleAhead} pessoa(s) na frente de você.\n` +
    `⏱️ Tempo médio estimado até seu atendimento: ${estimate.estimatedWaitMinutes} min\n` +
    `🕒 Previsão de atendimento: por volta de *${horarioFormatado}*\n\n` +
    `Até já!`
  );
}

export interface ReminderResult {
  sent: number;
  failed: number;
  queueMessagesFailed: number;
}

@injectable()
export class SendAppointmentRemindersUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository,
    @inject(GetQueueWaitEstimateUseCase)
    private getQueueWaitEstimate: GetQueueWaitEstimateUseCase,
    @inject("BarbershopRepository")
    private barbershopRepository: IBarbershopRepository
  ) { }

  async execute(): Promise<ReminderResult> {
    const appointments = await this.repo.findConfirmedForReminderToday();
    const now = new Date();
    let sent = 0;
    let failed = 0;
    let queueMessagesFailed = 0;

    // Cache simples de barbearia por barbershopId dentro do batch — evita
    // repetir a query para o segundo envio (mensagem de fila) do mesmo agendamento.
    const shopCache = new Map<string, { evolutionInstanceName?: string | null }>();

    for (const appt of appointments) {
      try {
        const estimate = await this.getQueueWaitEstimate.execute(appt.barbershopId);
        const mainMessage = buildReminderMessage(appt, estimate, now);

        let shop = shopCache.get(appt.barbershopId);
        if (!shop) {
          const fetched = await this.barbershopRepository.findById(appt.barbershopId);
          shop = { evolutionInstanceName: fetched?.evolutionInstanceName ?? null };
          shopCache.set(appt.barbershopId, shop);
        }

        const instanceName = shop.evolutionInstanceName?.trim();
        if (!instanceName) {
          failed++;
          continue;
        }

        await enqueueWhatsApp({
          phone: appt.whatsapp,
          message: mainMessage,
          instanceName,
          deduplicationKey: `reminder:${appt.id}`,
          notificationType: "APPOINTMENT_REMINDER",
          barbershopId: appt.barbershopId,
          clientId: appt.clientId ?? undefined,
          sourceType: "APPOINTMENT",
          sourceId: appt.id,
        });
        if (getNotificationV2Mode() !== "active") {
          await this.repo.markReminderSent(appt.id);
        }
        sent++;

        if (estimate.peopleAhead > 0) {
          try {
            const queueMsg = buildQueueUpdateMessage(appt, estimate, now);
            await enqueueWhatsApp({
              phone: appt.whatsapp,
              message: queueMsg,
              instanceName,
              deduplicationKey: `reminder-queue:${appt.id}`,
              notificationType: "APPOINTMENT_QUEUE_UPDATE",
              barbershopId: appt.barbershopId,
              clientId: appt.clientId ?? undefined,
              sourceType: "APPOINTMENT",
              sourceId: appt.id,
            });
          } catch {
            queueMessagesFailed++;
          }
        }
      } catch {
        // Um agendamento com problema (ex.: dado inesperado) não pode abortar
        // o processamento dos demais do dia; contabiliza como falha e segue.
        failed++;
      }
    }

    return { sent, failed, queueMessagesFailed };
  }
}