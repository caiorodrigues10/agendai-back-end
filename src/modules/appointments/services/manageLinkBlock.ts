import { getFrontendUrl } from "@/shared/constants/env";
import { createPublicAppointmentToken } from "./publicAppointmentToken";

const DAY_SECONDS = 86_400;

/**
 * Link de remarcar/cancelar das mensagens ao cliente. Só entra para quem marcou
 * pelo site (`source = PUBLIC`). O link vale até depois do dia marcado, com o
 * mínimo de 14 dias.
 */
export function buildManageLinkBlock(appointment: {
  id: string;
  barbershopId: string;
  source?: string | null;
  publicAccessVersion?: number | null;
  date: Date | string;
}): string {
  if (appointment.source !== "PUBLIC") return "";

  const untilDate = Math.ceil((new Date(appointment.date).getTime() - Date.now()) / 1000);
  const token = createPublicAppointmentToken(
    appointment.id,
    appointment.barbershopId,
    appointment.publicAccessVersion ?? 1,
    "manage",
    Math.max(14 * DAY_SECONDS, untilDate + 2 * DAY_SECONDS)
  );

  return `\n\n🔁 Remarcar ou cancelar: ${getFrontendUrl()}/agendamento/gerenciar?token=${token}`;
}

/** "Corte com João": o primeiro nome basta para o cliente saber quem vai atender. */
export function withStaffName(service: string, staffName?: string | null): string {
  const first = staffName?.trim().split(/\s+/)[0];
  return first ? `${service} com ${first}` : service;
}
