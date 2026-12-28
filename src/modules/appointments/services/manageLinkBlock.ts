import { getFrontendUrl } from "@/shared/constants/env";
import { createShortManageCode } from "./publicAppointmentToken";

/** Endereço curto da página onde o cliente remarca ou cancela. */
export function buildManageUrl(appointmentId: string, publicAccessVersion?: number | null): string {
  return `${getFrontendUrl()}/g#${createShortManageCode(appointmentId, publicAccessVersion ?? 1)}`;
}

/** Opções de remarcar e cancelar das mensagens ao cliente. */
export function buildManageLinkBlock(
  appointment: { id: string; publicAccessVersion?: number | null },
  policy: { cancel: boolean; reschedule: boolean } = { cancel: true, reschedule: true }
): string {
  const options = [policy.reschedule && "*remarcar*", policy.cancel && "*cancelar*"]
    .filter(Boolean)
    .join(" ou ");
  if (!options) return "";
  const url = buildManageUrl(appointment.id, appointment.publicAccessVersion);
  return `\n\n🔁 Precisa mudar? Responda ${options}, ou toque:\n${url}`;
}

/** "Corte com João": o primeiro nome basta para o cliente saber quem vai atender. */
export function withStaffName(service: string, staffName?: string | null): string {
  const first = staffName?.trim().split(/\s+/)[0];
  return first ? `${service} com ${first}` : service;
}
