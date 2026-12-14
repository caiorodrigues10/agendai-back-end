import { isPlaceholderWhatsApp } from "@/modules/queue/utils/queueDuplicate";

/** WhatsApp em dígitos (10–11) para a chave única do CRM; null se inválido/placeholder. */
export function salonClientWhatsappKey(whatsapp: string): string | null {
  if (isPlaceholderWhatsApp(whatsapp)) return null;
  const digits = whatsapp.replace(/\D/g, "");
  const national =
    (digits.length === 12 || digits.length === 13) && digits.startsWith("55")
      ? digits.slice(2)
      : digits;
  if (national.length < 10 || national.length > 11) return null;
  return national;
}

export function salonClientDisplayName(name: string): string | null {
  const trimmed = name.trim().slice(0, 200);
  return trimmed.length >= 2 ? trimmed : null;
}

/**
 * A identidade automática do CRM é apenas telefone válido. Nome não é uma
 * identidade: duas pessoas podem ter o mesmo nome e nunca devem ser unidas.
 */
export function salonClientCrmKey(whatsapp: string, name: string): string | null {
  void name;
  return salonClientWhatsappKey(whatsapp);
}

export function isSyntheticSalonClientWhatsapp(whatsapp: string): boolean {
  return whatsapp.startsWith("np:");
}

/** Esconde chave sintética na API (UI mostra “Sem WhatsApp”). */
export function salonClientPublicWhatsapp(whatsapp: string): string {
  return isSyntheticSalonClientWhatsapp(whatsapp) ? "" : whatsapp;
}

type SalonClientWriter = {
  salonClient: {
    findFirst: (args: { where: { barbershopId: string; normalizedWhatsapp: string }; select: { id: true } }) => Promise<{ id: string } | null>;
    createMany: (args: {
      data: Array<{ barbershopId: string; name: string; whatsapp: string; normalizedWhatsapp: string }>;
      skipDuplicates: boolean;
    }) => Promise<{ count: number }>;
    update: (args: { where: { id: string }; data: { name: string }; select: { id: true } }) => Promise<{ id: string }>;
  };
};

/**
 * Cria ou atualiza o CRM do salão a partir de fila/agenda.
 *
 * **Idempotente sob concorrência**: o `INSERT` usa
 * `createMany({ skipDuplicates: true })` (= `INSERT ... ON CONFLICT DO NOTHING`
 * no Postgres) em vez de `create`.
 *
 * Por quê: duas reservas simultâneas do **mesmo** WhatsApp faziam as duas
 * lerem "cliente não existe" e criarem em paralelo → `P2002` na chave única
 * `(barbershopId, normalizedWhatsapp)` → **500**. E `catch` não resolvia:
 * dentro da transação do agendamento o erro aborta o tx no Postgres (a
 * transação fica em estado abortado e qualquer comando posterior falha).
 *
 * Com `ON CONFLICT DO NOTHING` a segunda transação simplesmente não insere,
 * relê a linha criada pela primeira e continua — o limite por cliente do
 * cupom continua valendo (é reavaliado sob o lock do voucher).
 */
export async function upsertSalonClientRecord(
  db: SalonClientWriter,
  barbershopId: string,
  name: string,
  whatsapp: string
): Promise<{ id: string } | null> {
  const key = salonClientCrmKey(whatsapp, name);
  // "Pedro (resp. Maria)" é um dependente: o dono do telefone é o responsável.
  const responsible = name.match(/\(resp\.\s*([^()]+)\)\s*$/i)?.[1];
  const displayName = salonClientDisplayName(responsible ?? name);
  if (!key || !displayName) return null;
  const existing = await db.salonClient.findFirst({
    where: { barbershopId, normalizedWhatsapp: key },
    select: { id: true },
  });
  if (existing) {
    return db.salonClient.update({ where: { id: existing.id }, data: { name: displayName }, select: { id: true } });
  }

  await db.salonClient.createMany({
    data: [{ barbershopId, name: displayName, whatsapp: key, normalizedWhatsapp: key }],
    skipDuplicates: true,
  });

  // Relê: se outra transação criou na mesma hora, é a linha dela (mesmo id).
  const created = await db.salonClient.findFirst({
    where: { barbershopId, normalizedWhatsapp: key },
    select: { id: true },
  });
  if (!created) return null;
  return db.salonClient.update({ where: { id: created.id }, data: { name: displayName }, select: { id: true } });
}