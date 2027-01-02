export interface QueueAddon {
  addonId: string;
  name: string;
  unitPrice: number;
  durationMinutes: number;
}

/** Soma o que foi gravado no item da fila. Coluna vazia vale zero. */
export function queueAddonTotals(value: unknown) {
  const list = (Array.isArray(value) ? value : []) as QueueAddon[];
  const cents = list.reduce((sum, addon) => sum + Math.round(Number(addon.unitPrice) * 100), 0);
  return {
    names: list.map((addon) => addon.name),
    price: cents / 100,
    minutes: list.reduce((sum, addon) => sum + Number(addon.durationMinutes), 0),
  };
}
