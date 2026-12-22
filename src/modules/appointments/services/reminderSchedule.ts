type Schedule = { id: string; date: Date | string; time: string };

const day = (value: Date | string) =>
  (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10);

/**
 * Chave de deduplicação do lembrete. Inclui dia e horário para que uma
 * remarcação gere um lembrete novo.
 */
export function reminderKey(prefix: "reminder" | "reminder-queue" | "reminder-eve", appt: Schedule): string {
  return `${prefix}:${appt.id}:${day(appt.date)}:${appt.time}`;
}

/**
 * Filtro para marcar `reminderSentAt`: um lembrete do horário antigo, enviado
 * depois da remarcação, não pode marcar o horário novo como lembrado.
 */
export function reminderSentWhere(appointmentId: string, key?: string | null) {
  const match = key?.match(/^reminder:[^:]+:(\d{4}-\d{2}-\d{2}):(\d{2}:\d{2})/);
  return {
    id: appointmentId,
    ...(match ? { date: new Date(match[1]), time: match[2] } : {}),
  };
}

/** O que gravar quando o provedor confirma o envio de um lembrete. */
export function reminderMark(appointmentId: string, key?: string | null) {
  const eve = key?.match(/^reminder-eve:[^:]+:(\d{4}-\d{2}-\d{2}):(\d{2}:\d{2})/);
  if (eve) {
    return {
      where: { id: appointmentId, date: new Date(eve[1]), time: eve[2] },
      data: { reminderEveSentAt: new Date() },
    };
  }
  return { where: reminderSentWhere(appointmentId, key), data: { reminderSentAt: new Date() } };
}
