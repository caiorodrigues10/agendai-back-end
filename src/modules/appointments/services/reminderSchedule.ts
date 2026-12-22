type Schedule = { id: string; date: Date | string; time: string };

const day = (value: Date | string) =>
  (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10);

/**
 * Chave de deduplicação do lembrete. Inclui dia e horário para que uma
 * remarcação gere um lembrete novo.
 */
export function reminderKey(prefix: "reminder" | "reminder-queue", appt: Schedule): string {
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
