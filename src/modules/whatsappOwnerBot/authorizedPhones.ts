import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";

/** Limite de números extras por salão (além do principal). */
export const MAX_EXTRA_WHATSAPP_NUMBERS = 5;

export type ShopPhones = {
  whatsapp?: string | null;
  extraWhatsappNumbers?: { normalizedPhone: string; disconnectedAt?: Date | null }[];
};

/** O número é o principal do salão ou um dos extras cadastrados? */
export function shopAllowsPhone(shop: ShopPhones, phone: string): boolean {
  if (!phone) return false;
  const item = shop.extraWhatsappNumbers?.find((entry) => entry.normalizedPhone === phone);
  if (item?.disconnectedAt) return false;
  return Boolean(item) || normalizeWhatsAppPhone(shop.whatsapp ?? "") === phone;
}
