import { sendPushToBarbershop } from "@/modules/notifications/services/pushNotificationService";
import { publishRealtime } from "@/shared/services/realtimeService";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("appointments:changes");

const pushMessages = {
  created: { title: "Novo agendamento", body: "Confira o novo horário na agenda.", tag: "appointment" },
  rescheduled: { title: "Agendamento remarcado", body: "Confira a alteração na agenda.", tag: "appointment-updated" },
  cancelled: { title: "Agendamento cancelado", body: "Consulte a disponibilidade na agenda.", tag: "appointment-cancelled" },
};

type PushChange = keyof typeof pushMessages;
type AppointmentChange = { id: string; barbershopId: string; date: Date | string };

// A tela bloqueada não deve expor nome, telefone, serviço ou motivo do cancelamento.
async function notifyShop(kind: PushChange, appointment: AppointmentChange) {
  const message = pushMessages[kind];
  // O Prisma salva o dia civil à meia-noite UTC. Converter para o fuso local mudaria o dia.
  const date = (appointment.date instanceof Date
    ? appointment.date.toISOString()
    : appointment.date).slice(0, 10);
  await sendPushToBarbershop(appointment.barbershopId, {
    title: message.title,
    body: message.body,
    tag: `${message.tag}-${appointment.id}`,
    date,
    url: `/app/appointments?date=${date}`,
  });
}

/** Chamar após persistir. A entrega do push não participa da transação nem atrasa a resposta. */
export function publishAppointmentChange(kind: PushChange | "updated", appointment: AppointmentChange): void {
  publishRealtime(appointment.barbershopId, "appointments:changed");
  if (kind === "updated") return;

  void notifyShop(kind, appointment).catch(() => {
    logger.warn(
      { kind, appointmentId: appointment.id, barbershopId: appointment.barbershopId },
      "Falha ao enviar notificação push da agenda",
    );
  });
}
