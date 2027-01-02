import { removeAppointmentFromQueue } from "@/modules/queue/services/removeAppointmentFromQueue";
import { runTransaction, type AppTx } from "@/shared/infra/persistence/transactions";
import {
  publicAppointmentManagementRepository,
  publicAppointmentSelect,
} from "@/modules/appointments/infra/persistence/publicAppointmentManagementRepository";

import { AppError } from "@/shared/errors/AppError";
import { runAppointmentTransaction } from "../appointmentAtomic";
import { refundPromotionUsages } from "@/modules/pricingEngine/appointmentPricing";
import {
  createPublicAppointmentToken,
  readShortManageCode,
  readPublicAppointmentToken,
} from "../../services/publicAppointmentToken";
import { publishAppointmentChange } from "../../services/publishAppointmentChange";
import { notifyClientSchedule } from "../../services/notifyClientSchedule";
import { enqueueEmail } from "@/shared/infra/queue/emailQueue";
import { getOwnerContactForBarbershop } from "@/modules/email/services/ownerContact";
import { getModuleLogger } from "@/shared/utils/logger";
import { purgeAppointmentReferenceImages } from "@/modules/appointments/referenceImages/services/purgeAppointmentReferenceImages";
import { notifyOwnerCancellation } from "@/modules/appointments/services/notifyOwnerCancellation";
import { getShopTimezone, shopDateTimeInstant } from "@/modules/financial/ledger/shopTime";

const logger = getModuleLogger("appointments:public-management");

const URGENT_WINDOW_MS = 24 * 60 * 60 * 1000; // 24h

function appointmentInstant(date: string, time: string, timezone: string): Date {
  return shopDateTimeInstant(date, time, timezone) ?? new Date(`${date}T${time}:00-03:00`);
}

/**
 * Campos expostos ao cliente do agendamento.
 *
 * `caseId`, `caseName` e `practiceArea` ficam de fora de propósito: dados de
 * caso/processo são internos do escritório e nunca vão para o portal público.
 */

async function getAppointment(id: string, barbershopId: string, version: number) {
  const appointment = await publicAppointmentManagementRepository.findAppointment({
    id,
    barbershopId,
  });
  if (!appointment || appointment.publicAccessVersion !== version) {
    throw new AppError(
      "Link de agendamento inválido ou expirado",
      401,
      undefined,
      "INVALID_APPOINTMENT_TOKEN"
    );
  }
  return appointment;
}

/** Aceita o código curto do WhatsApp e o token longo dos links já enviados. */
async function findByManageToken(token: string) {
  const short = readShortManageCode(token);
  if (!short) {
    const payload = readPublicAppointmentToken(token, "manage");
    return getAppointment(payload.sub, payload.barbershopId, payload.version);
  }
  const appointment = await publicAppointmentManagementRepository.findAppointment({
    id: short.appointmentId,
  });
  // O link curto vence dois dias depois do dia marcado.
  if (
    !appointment ||
    !short.matches(appointment.publicAccessVersion) ||
    appointment.date.getTime() + 3 * 86_400_000 < Date.now()
  ) {
    throw new AppError(
      "Link de agendamento inválido ou expirado",
      401,
      undefined,
      "INVALID_APPOINTMENT_TOKEN"
    );
  }
  return appointment;
}

export class PublicAppointmentManagementUseCase {
  async exchange(token: string) {
    const appointment = await findByManageToken(token);
    return {
      appointment,
      sessionToken: createPublicAppointmentToken(
        appointment.id,
        appointment.barbershopId,
        appointment.publicAccessVersion,
        "session"
      ),
    };
  }

  async get(sessionToken: string) {
    const payload = readPublicAppointmentToken(sessionToken, "session");
    return getAppointment(payload.sub, payload.barbershopId, payload.version);
  }

  async cancel(sessionToken: string, reason?: string) {
    const appointment = await this.get(sessionToken);
    if (appointment.status !== "CONFIRMED")
      throw new AppError(
        "Este agendamento não pode mais ser cancelado",
        409,
        undefined,
        "APPOINTMENT_NOT_CHANGEABLE"
      );
    const policy = await publicAppointmentManagementRepository.upsertAppointmentPolicyForCancel(
      appointment.barbershopId
    );
    const shopTimezone = await getShopTimezone(appointment.barbershopId);
    if (!policy.allowPublicCancellation)
      throw new AppError(
        "O cancelamento pelo cliente está desativado neste estabelecimento",
        409,
        undefined,
        "APPOINTMENT_CHANGE_DEADLINE"
      );
    if (
      appointmentInstant(
        appointment.date.toISOString().slice(0, 10),
        appointment.time,
        shopTimezone
      ).getTime() -
        Date.now() <
        policy.cancelNoticeMinutes * 60_000
    ) {
      throw new AppError(
        "O prazo para cancelar este agendamento foi encerrado",
        409,
        undefined,
        "APPOINTMENT_CHANGE_DEADLINE"
      );
    }
    const cancelled = await runTransaction(async (tx: AppTx) => {
      const updated = await tx.appointment.update({
        where: { id: appointment.id },
        data: {
          status: "CANCELLED",
          canceledAt: new Date(),
          cancellationSource: "CUSTOMER",
          cancellationReason: reason?.slice(0, 300),
        },
        select: publicAppointmentSelect,
      });
      // Cancelamento devolve o uso das promoções (o limite volta a valer).
      await refundPromotionUsages(tx, appointment.id);
      return updated;
    });
    await removeAppointmentFromQueue(cancelled.barbershopId, cancelled.id, "Cancelado pelo cliente");
    publishAppointmentChange("cancelled", cancelled);

    // Avisa o DONO por WhatsApp (TODOS os cancelamentos do cliente, não só
    // os urgentes). Fire-and-forget: a resposta ao cliente não espera o
    // envio e nenhuma falha de WhatsApp derruba o cancelamento.
    void notifyOwnerCancellation({
      appointmentId: cancelled.id,
      barbershopId: cancelled.barbershopId,
      clientName: cancelled.customerName ?? cancelled.client?.name ?? "",
      serviceName: cancelled.service?.name ?? "",
      shopName: cancelled.barbershop?.name ?? "",
      appointmentDate: cancelled.date,
      appointmentTime: cancelled.time,
      // Status ANTES do cancelamento (o snapshot do cliente).
      appointmentStatus: appointment.status,
      reason: reason ?? null,
    }).catch((err) =>
      logger.error(
        { err, appointmentId: cancelled.id },
        "Failed to notify owner about client cancellation"
      )
    );

    // LGPD: o cancelamento remove a mídia de cliente na hora (o cron
    // `referenceImagesCleanup` reprocessa se o storage falhar).
    await purgeAppointmentReferenceImages(appointment.barbershopId, appointment.id);

    // Se o cancelamento é nas próximas 24h, notifica o salão — dono precisa
    // reagendar ou abrir a vaga para outra cliente.
    const msUntilAppointment =
      appointmentInstant(
        cancelled.date.toISOString().slice(0, 10),
        cancelled.time,
        shopTimezone
      ).getTime() - Date.now();

    if (msUntilAppointment >= 0 && msUntilAppointment < URGENT_WINDOW_MS) {
      void getOwnerContactForBarbershop(cancelled.barbershopId)
        .then((owner) => {
          if (!owner) return;
          return enqueueEmail({
            kind: "appointment_urgent_cancelled",
            ownerName: owner.name,
            email: owner.email,
            cancelledBy: "CLIENTE",
            clientName: cancelled.customerName ?? cancelled.client?.name ?? undefined,
            serviceName: cancelled.service?.name,
            originalTime: cancelled.time,
            deduplicationKey: `appt-cancelled:${cancelled.id}`,
          });
        })
        .catch((err) =>
          logger.error({ err, appointmentId: cancelled.id }, "Failed to queue urgent cancel email")
        );
    }

    return cancelled;
  }

  async reschedule(sessionToken: string, date: string, time: string) {
    const appointment = await this.get(sessionToken);
    if (appointment.status !== "CONFIRMED")
      throw new AppError(
        "Este agendamento não pode mais ser remarcado",
        409,
        undefined,
        "APPOINTMENT_NOT_CHANGEABLE"
      );
    const policy = await publicAppointmentManagementRepository.upsertAppointmentPolicyForReschedule(
      appointment.barbershopId
    );
    const shopTimezone = await getShopTimezone(appointment.barbershopId);
    if (!policy.allowPublicReschedule)
      throw new AppError(
        "A remarcação pelo cliente está desativada neste estabelecimento",
        409,
        undefined,
        "APPOINTMENT_CHANGE_DEADLINE"
      );
    if (
      appointmentInstant(
        appointment.date.toISOString().slice(0, 10),
        appointment.time,
        shopTimezone
      ).getTime() -
        Date.now() <
        policy.rescheduleNoticeMinutes * 60_000
    ) {
      throw new AppError(
        "O prazo para remarcar este agendamento foi encerrado",
        409,
        undefined,
        "APPOINTMENT_CHANGE_DEADLINE"
      );
    }

    const updated = await runAppointmentTransaction(
      appointment.barbershopId,
      date,
      undefined,
      async (tx, bookable) => {
        await bookable(
          {
            barbershopId: appointment.barbershopId,
            serviceId: appointment.serviceId,
            staffId: appointment.staffId,
            customerName: appointment.customerName,
            whatsapp: appointment.whatsapp,
            date,
            time,
          },
          tx,
          {
            excludeAppointmentId: appointment.id,
            bookedComboId: appointment.comboId ?? undefined,
          }
        );
        return tx.appointment.update({
          where: { id: appointment.id },
          data: {
            date: new Date(date),
            time,
            publicAccessVersion: { increment: 1 },
            ...((date !== appointment.date.toISOString().slice(0, 10) ||
              time !== appointment.time) && { reminderSentAt: null, reminderEveSentAt: null }),
          },
          select: publicAppointmentSelect,
        });
      }
    );
    publishAppointmentChange("rescheduled", updated);
    if (date !== appointment.date.toISOString().slice(0, 10) || time !== appointment.time) {
      void notifyClientSchedule(appointment.id, "rescheduled");
    }

    // Se a remarcação alterou um horário nas próximas 24h, avisa o salão.
    const oldMsUntil =
      appointmentInstant(
        appointment.date.toISOString().slice(0, 10),
        appointment.time,
        shopTimezone
      ).getTime() - Date.now();
    if (oldMsUntil >= 0 && oldMsUntil < URGENT_WINDOW_MS) {
      void getOwnerContactForBarbershop(updated.barbershopId)
        .then((owner) => {
          if (!owner) return;
          return enqueueEmail({
            kind: "appointment_urgent_rescheduled",
            ownerName: owner.name,
            email: owner.email,
            originalTime: appointment.time,
            newTime: updated.time,
            clientName: updated.customerName ?? updated.client?.name ?? undefined,
            serviceName: updated.service?.name,
            deduplicationKey: `appt-rescheduled:${appointment.id}:${updated.time}`,
          });
        })
        .catch((err) =>
          logger.error(
            { err, appointmentId: appointment.id },
            "Failed to queue urgent reschedule email"
          )
        );
    }

    return {
      appointment: updated,
      manageToken: createPublicAppointmentToken(
        updated.id,
        updated.barbershopId,
        updated.publicAccessVersion
      ),
    };
  }
}
