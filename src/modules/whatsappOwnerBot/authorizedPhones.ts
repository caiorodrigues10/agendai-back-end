import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";

/** Limite de números extras por salão (além do principal). */
export const MAX_EXTRA_WHATSAPP_NUMBERS = 5;

export type ShopPhones = {
  whatsapp?: string | null;
  extraWhatsappNumbers?: { normalizedPhone: string; disconnectedAt?: Date | null }[];
  /** Funcionários ativos com telefone (ver `staffPhonesSelect`). */
  users?: { phone: string | null }[];
};

export const staffPhonesSelect = {
  where: { role: "EMPLOYEE" as const, active: true, deletedAt: null, phone: { not: null } },
  select: { phone: true },
};

/** O número é o principal do salão ou um dos extras cadastrados? */
export function shopAllowsPhone(shop: ShopPhones, phone: string): boolean {
  if (!phone) return false;
  const item = shop.extraWhatsappNumbers?.find((entry) => entry.normalizedPhone === phone);
  if (item?.disconnectedAt) return false;
  if (item || normalizeWhatsAppPhone(shop.whatsapp ?? "") === phone) return true;
  return Boolean(shop.users?.some((user) => user.phone === phone));
}

/** Só entra por ser funcionário: acesso limitado à agenda. */
export function isStaffOnlyPhone(shop: ShopPhones, phone: string): boolean {
  if (normalizeWhatsAppPhone(shop.whatsapp ?? "") === phone) return false;
  if (shop.extraWhatsappNumbers?.some((entry) => entry.normalizedPhone === phone)) return false;
  return Boolean(shop.users?.some((user) => user.phone === phone));
}
