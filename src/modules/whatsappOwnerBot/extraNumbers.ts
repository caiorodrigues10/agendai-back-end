import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { requestContext } from "@/shared/infra/http/requestContext";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";
import { MAX_EXTRA_WHATSAPP_NUMBERS } from "./authorizedPhones";

/** DDD + número, com ou sem 55. Devolve null quando não parece um telefone. */
export function parseExtraPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 13) return null;
  return normalizeWhatsAppPhone(digits) || null;
}

async function mainPhone(barbershopId: string): Promise<string> {
  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { whatsapp: true },
  });
  if (!shop) throw new AppError("Estabelecimento não encontrado", 404);
  return normalizeWhatsAppPhone(shop.whatsapp ?? "") ?? "";
}

function findRows(barbershopId: string) {
  return prisma.barbershopWhatsAppNumber.findMany({
    where: { barbershopId },
    orderBy: { createdAt: "asc" },
    select: { id: true, normalizedPhone: true, disconnectedAt: true },
  });
}

/** Só os extras: a linha do principal (quando desconectado) não conta. */
export async function listExtraNumbers(barbershopId: string) {
  const main = await mainPhone(barbershopId);
  return (await findRows(barbershopId)).filter((item) => item.normalizedPhone !== main);
}

/** Principal primeiro, depois os extras, cada um com o estado da conexão. */
export async function listDevices(barbershopId: string) {
  const main = await mainPhone(barbershopId);
  const rows = await findRows(barbershopId);
  const mainRow = rows.find((item) => item.normalizedPhone === main);
  const extras = rows
    .filter((item) => item.normalizedPhone !== main)
    .map((item) => ({
      id: item.id,
      phone: item.normalizedPhone,
      main: false,
      connected: !item.disconnectedAt,
    }));
  if (!main) return extras;
  return [{ id: null, phone: main, main: true, connected: !mainRow?.disconnectedAt }, ...extras];
}

/** Desconecta ou reconecta um único número, sem tirá-lo da lista. */
export async function setNumberConnection(
  barbershopId: string,
  phone: string,
  connected: boolean
): Promise<void> {
  const known = (await listDevices(barbershopId)).some((item) => item.phone === phone);
  if (!known) throw new AppError("Número não encontrado", 404);

  const disconnectedAt = connected ? null : new Date();
  await prisma.barbershopWhatsAppNumber.upsert({
    where: { barbershopId_normalizedPhone: { barbershopId, normalizedPhone: phone } },
    create: { barbershopId, normalizedPhone: phone, disconnectedAt },
    update: { disconnectedAt },
  });
  if (!connected) {
    await prisma.ownerBotLink.updateMany({
      where: { barbershopId, normalizedPhone: phone, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}

export async function addExtraNumber(barbershopId: string, raw: string) {
  const phone = parseExtraPhone(raw);
  if (!phone) throw new AppError("Informe o número com DDD", 400);

  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { whatsapp: true },
  });
  if (!shop) throw new AppError("Estabelecimento não encontrado", 404);
  if (normalizeWhatsAppPhone(shop.whatsapp ?? "") === phone) {
    throw new AppError("Esse já é o número principal do salão", 409);
  }

  const current = await listExtraNumbers(barbershopId);
  if (current.some((item) => item.normalizedPhone === phone)) {
    throw new AppError("Esse número já está cadastrado", 409);
  }
  if (current.length >= MAX_EXTRA_WHATSAPP_NUMBERS) {
    throw new AppError(`O limite é de ${MAX_EXTRA_WHATSAPP_NUMBERS} números extras`, 409);
  }

  // Um número de outro estabelecimento não pode ser "puxado" para este.
  // Contexto sem salão: com o RLS do dono, os números dos outros ficariam invisíveis.
  // Sobras de estabelecimento apagado (inativo e sem número) não prendem o telefone.
  await requestContext.run({}, async () => {
    const leftover = {
      normalizedPhone: phone,
      barbershopId: { not: barbershopId },
      barbershop: { active: false, whatsapp: "" },
    };
    await prisma.ownerBotLink.updateMany({
      where: { ...leftover, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await prisma.barbershopWhatsAppNumber.deleteMany({ where: leftover });
  });

  const [asExtra, candidates] = await requestContext.run({}, async () =>
    Promise.all([
      prisma.barbershopWhatsAppNumber.findFirst({
        where: { normalizedPhone: phone, barbershopId: { not: barbershopId } },
        select: { id: true },
      }),
      prisma.barbershop.findMany({
        where: { id: { not: barbershopId }, whatsapp: { endsWith: phone.slice(-4) } },
        select: { whatsapp: true },
      }),
    ])
  );
  if (asExtra || candidates.some((c) => normalizeWhatsAppPhone(c.whatsapp ?? "") === phone)) {
    throw new AppError("Esse número já está em uso em outro estabelecimento", 409);
  }

  return prisma.barbershopWhatsAppNumber.create({
    data: { barbershopId, normalizedPhone: phone },
    select: { id: true, normalizedPhone: true },
  });
}

/** Remove o número e corta o acesso na hora (revoga o vínculo). */
export async function removeExtraNumber(barbershopId: string, id: string): Promise<void> {
  const item = await prisma.barbershopWhatsAppNumber.findFirst({ where: { id, barbershopId } });
  if (!item) throw new AppError("Número não encontrado", 404);
  // Apagar primeiro já corta o acesso: o bot confere a lista a cada mensagem.
  await prisma.barbershopWhatsAppNumber.delete({ where: { id: item.id } });
  await prisma.ownerBotLink.updateMany({
    where: { barbershopId, normalizedPhone: item.normalizedPhone, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
