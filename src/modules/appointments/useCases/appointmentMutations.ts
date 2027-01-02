import { removeAppointmentFromQueue } from "@/modules/queue/services/removeAppointmentFromQueue";
import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { appointmentTransactions } from "../infra/appointmentTransactions";
import { getModuleLogger } from "@/shared/utils/logger";
import type { IClientPackageRepository } from "@/modules/packages/repositories/IClientPackageRepository";
import { resolveCaseSnapshot } from "@/modules/clients/utils/resolveCaseSnapshot";
import { refundPromotionUsages } from "@/modules/pricingEngine/appointmentPricing";
import type { IAppointmentRepository } from "../repositories/IAppointmentRepository";
import type { IAppointmentCancellationRepository } from "../repositories/IAppointmentCancellationRepository";
import type { IUpdateAppointmentDTO, IAppointmentResponseDTO } from "../dtos/IAppointmentDTO";
import { purgeAppointmentReferenceImages } from "../referenceImages/services/purgeAppointmentReferenceImages";
import { buildPublicBookingUrl, notifyClientCancellation } from "../services/notifyClientCancellation";
import { publishAppointmentChange } from "../services/publishAppointmentChange";
import { notifyClientSchedule } from "../services/notifyClientSchedule";
import { getAuthorizedAppointment, type AppointmentActor } from "../utils/appointmentAccess";
import { type AppointmentAtomicDeps, runAppointmentTransaction, UNIT_TEST_ATOMIC_DEPS } from "./appointmentAtomic";

const cancellationLogger = getModuleLogger("appointments:cancel");

const FORBIDDEN_TRANSITIONS = new Set(["COMPLETED", "CHECKED_IN", "CANCELLED"]);

@injectable()
export class UpdateAppointmentUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository
  ) {}

  async execute(
    id: string,
    data: IUpdateAppointmentDTO,
    requestingUser: AppointmentActor,
    deps?: AppointmentAtomicDeps
  ): Promise<IAppointmentResponseDTO> {
    const appointment = await getAuthorizedAppointment(this.repo, id, requestingUser);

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
    // Novo dia ou horário pede um novo lembrete; trocar só o profissional, não.
    const currentDay = new Date(appointment.date).toISOString().slice(0, 10);
    const scheduleChanged =
      (updateData.date !== undefined &&
        new Date(updateData.date).toISOString().slice(0, 10) !== currentDay) ||
      (updateData.time !== undefined && updateData.time !== appointment.time);
    if (isReschedule && deps !== UNIT_TEST_ATOMIC_DEPS) {
      const target = updateData.date ?? appointment.date;
      const date = (target instanceof Date ? target.toISOString() : String(target)).slice(0, 10);
      const rescheduled = await runAppointmentTransaction(
        appointment.barbershopId,
        date,
        deps,
        async (tx, bookable) => {
          await bookable(
            {
              barbershopId: appointment.barbershopId,
              serviceId: appointment.serviceId,
              staffId: updateData.staffId ?? appointment.staffId,
              customerName: appointment.customerName,
              whatsapp: appointment.whatsapp,
              date: updateData.date ?? date,
              time: updateData.time ?? appointment.time,
            },
            tx,
            { excludeAppointmentId: id, bookedComboId: appointment.comboId ?? undefined }
          );
          return tx.appointment.update({
            where: { id },
            data: {
              ...(updateData.date && { date: new Date(updateData.date) }),
              ...(updateData.time && { time: updateData.time }),
              ...(updateData.staffId !== undefined && { staffId: updateData.staffId }),
              ...(scheduleChanged && { reminderSentAt: null, reminderEveSentAt: null }),
            },
            select: { id: true, barbershopId: true, date: true },
          });
        },
      );
      publishAppointmentChange("rescheduled", rescheduled);
      if (scheduleChanged) void notifyClientSchedule(id, "rescheduled");
      return getAuthorizedAppointment(this.repo, id, requestingUser);
    }

    const updated = await this.repo.update(id, updateData);

    // No-show devolve o uso das promoções (o limite volta a valer) — o
    // snapshot de preço do agendamento permanece intacto.
    if (data.status === "NO_SHOW" && appointment.status !== "NO_SHOW") {
      try {
        await appointmentTransactions.tx(async (tx) => {
          await refundPromotionUsages(tx, id);
        });
      } catch {
        // Falha na devolução não desfaz a marcação de no-show.
      }
    }

    if (data.status === "NO_SHOW") {
      await removeAppointmentFromQueue(appointment.barbershopId, id, "Cliente não compareceu");
    }

    publishAppointmentChange(isReschedule ? "rescheduled" : "updated", updated);
    return updated;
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
  ) {}

  async execute(
    id: string,
    requestingUser: AppointmentActor,
    reason?: string,
    options?: { notifyClient?: boolean }
  ): Promise<void> {
    const appointment = await getAuthorizedAppointment(this.repo, id, requestingUser);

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

    await removeAppointmentFromQueue(appointment.barbershopId, id, "Agendamento cancelado");
    publishAppointmentChange("cancelled", appointment);

    // LGPD: o cancelamento remove a mídia de cliente na hora (o cron
    // reprocessa se o storage falhar).
    await purgeAppointmentReferenceImages(appointment.barbershopId, id);
  }
}
