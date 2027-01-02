/** Campos necessários para saber quanto tempo um agendamento ocupa. */
export const OCCUPANCY_SELECT = {
  comboId: true,
  addons: { select: { durationMinutes: true, quantity: true } },
  items: { select: { durationMinutes: true } },
  combo: {
    select: {
      durationMinutes: true,
      items: { select: { service: { select: { avgTimeMinutes: true } } } },
    },
  },
  service: { select: { avgTimeMinutes: true } },
} as const;

export interface Occupancy {
  comboId?: string | null;
  addons?: Array<{ durationMinutes: number; quantity: number }> | null;
  items?: Array<{ durationMinutes: number }> | null;
  combo?: {
    durationMinutes: number | null;
    items: Array<{ service: { avgTimeMinutes: number } }>;
  } | null;
  service?: { avgTimeMinutes: number } | null;
}

/**
 * Combo ocupa o tempo inteiro: o registrado na reserva e, na falta, o do combo.
 * `serviceId` de um combo aponta só para o primeiro serviço dele.
 */
export function occupiedMinutes(appointment: Occupancy): number {
  const addons = (appointment.addons ?? []).reduce(
    (total, addon) => total + addon.durationMinutes * addon.quantity,
    0
  );
  return baseMinutes(appointment) + addons;
}

function baseMinutes(appointment: Occupancy): number {
  if (appointment.comboId) {
    const booked = (appointment.items ?? []).reduce((total, item) => total + item.durationMinutes, 0);
    if (booked > 0) return booked;
    const combo = appointment.combo;
    const current =
      combo?.durationMinutes ??
      (combo?.items ?? []).reduce((total, item) => total + item.service.avgTimeMinutes, 0);
    if (current > 0) return current;
  }
  return appointment.service?.avgTimeMinutes ?? 30;
}
