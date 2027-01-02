import type { AppTx } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";

export interface PickedAddon {
  addonId: string;
  name: string;
  unitPrice: number;
  durationMinutes: number;
  commissionable: boolean;
}

/**
 * Adicionais cadastrados no Catálogo do painel (`service_addons`).
 * No portal público, só os marcados como públicos.
 */
export async function listAddonLinks(
  db: AppTx,
  barbershopId: string,
  options: { serviceId?: string; publicOnly?: boolean } = {}
) {
  const rows = await db.serviceAddon.findMany({
    where: {
      service: { barbershopId },
      ...(options.serviceId && { serviceId: options.serviceId }),
      ...(options.publicOnly && { isPublic: true }),
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  return rows.map((row) => ({
    serviceId: row.serviceId,
    addonId: row.id,
    name: row.name,
    unitPrice: Number(row.price),
    durationMinutes: row.avgTimeMinutes,
    commissionable: true,
  }));
}

/**
 * `appointment_addons` aponta para `salon_addons`: espelha lá, com o mesmo id,
 * o que foi escolhido do Catálogo.
 */
export async function mirrorAddons(db: AppTx, barbershopId: string, addons: PickedAddon[]) {
  for (const addon of addons) {
    const data = {
      name: addon.name,
      price: addon.unitPrice,
      durationMinutes: addon.durationMinutes,
    };
    await db.salonAddon.upsert({
      where: { id: addon.addonId },
      create: { id: addon.addonId, barbershopId, ...data },
      update: data,
    });
  }
}

/** Confere a escolha contra o catálogo: preço e tempo nunca vêm do navegador. */
export async function loadAddonSelection(
  db: AppTx,
  barbershopId: string,
  serviceId: string,
  addonIds: string[],
  publicOnly: boolean
): Promise<PickedAddon[]> {
  const wanted = new Set(addonIds);
  const offered = await listAddonLinks(db, barbershopId, { serviceId, publicOnly });
  const picked = offered.filter((addon) => wanted.has(addon.addonId));
  if (picked.length !== wanted.size) {
    throw new AppError("Um dos adicionais não está disponível para este serviço", 400, undefined, "ADDON_NOT_LINKED");
  }
  return picked;
}
