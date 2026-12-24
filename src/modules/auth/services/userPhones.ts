import { prisma } from "@/libs/prismaClient";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";

export type PhoneKind = "account" | "main" | "extra";
export type PhoneOwner = { phone: string | null; role: string; barbershopId: string | null };

/** Só os 4 últimos dígitos saem do servidor. */
export const maskPhone = (phone: string) => `(••) •••••-${phone.slice(-4)}`;

/**
 * Números que podem receber um código da conta. Dono: o telefone da conta e os
 * números do salão que usam o bot (principal e extras). Demais usuários: só o
 * próprio telefone. Número desconectado do bot não recebe código.
 */
export async function allowedPhones(user: PhoneOwner) {
  const shop = user.barbershopId
    ? await prisma.barbershop.findUnique({
        where: { id: user.barbershopId },
        select: {
          whatsapp: true,
          extraWhatsappNumbers: {
            orderBy: { createdAt: "asc" },
            select: { normalizedPhone: true, disconnectedAt: true },
          },
        },
      })
    : null;

  const extras = shop?.extraWhatsappNumbers ?? [];
  const blocked = new Set(extras.filter((n) => n.disconnectedAt).map((n) => n.normalizedPhone));
  const candidates: { raw: string; kind: PhoneKind }[] = [{ raw: user.phone ?? "", kind: "account" }];
  if (user.role === "OWNER") {
    candidates.push({ raw: shop?.whatsapp ?? "", kind: "main" });
    for (const n of extras) candidates.push({ raw: n.normalizedPhone, kind: "extra" });
  }

  const found = new Map<string, PhoneKind>();
  for (const { raw, kind } of candidates) {
    const phone = normalizeWhatsAppPhone(raw);
    if (!phone || blocked.has(phone)) continue;
    // O mesmo número da conta e do salão aparece uma vez, com o papel no salão.
    if (!found.has(phone) || found.get(phone) === "account") found.set(phone, kind);
  }
  return [...found].map(([phone, kind]) => ({ phone, kind }));
}
