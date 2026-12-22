import { AsyncLocalStorage } from "node:async_hooks";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import * as phones from "./authorizedPhones";
import { isPlatformInstance as isPlatform } from "./ownerBotWebhook";
import { parseExtraPhone } from "./extraNumbers";
import { registerSalonWebhook } from "./salonWebhook";

/** Bot no número do próprio salão: atende o dono e/ou mais uma pessoa (só agenda). */
export type SalonScope = { barbershopId: string; instanceName: string; role: "owner" | "guest" };

/** Marca invisível das respostas: evita o bot responder a si mesmo na conversa "você". */
export const BOT_MARK = "\u2063";

/** O WhatsApp às vezes entrega o celular brasileiro sem o nono dígito. */
const samePhone = (a: string, b: string | null) => {
  const key = (p: string) => p.replace(/^(55\d{2})9(\d{8})$/, "$1$2");
  return Boolean(b) && key(a) === key(b!);
};

/**
 * Dono usando o próprio número conectado: a mensagem chega como `fromMe` na
 * conversa consigo mesmo. Devolve o corpo liberado para leitura, ou o original.
 */
export function asSelfChat(body: unknown): unknown {
  const root = body as any;
  const data = root?.data ?? root;
  const fromMe = data?.key?.fromMe === true || data?.fromMe === true;
  const digits = (jid: unknown) => String(jid ?? "").split("@")[0].split(":")[0];
  const self = digits(root?.sender);
  if (!fromMe || !self || self !== digits(data?.key?.remoteJid)) return body;
  if (JSON.stringify(data.message ?? {}).includes(BOT_MARK)) return body;
  return { ...root, data: { ...data, fromMe: false, key: { ...data.key, fromMe: false } } };
}

export const salonScope = new AsyncLocalStorage<SalonScope>();

export async function findSalonScope(instanceName: string | undefined, phone: string): Promise<SalonScope | null> {
  if (!instanceName?.startsWith("shop-")) return null;
  const bot = await prisma.salonBot.findFirst({
    where: { enabled: true, barbershop: { evolutionInstanceName: instanceName } },
  });
  if (!bot) return null;
  const role = samePhone(phone, bot.ownerPhone) ? "owner" : samePhone(phone, bot.guestPhone) ? "guest" : null;
  return role ? { barbershopId: bot.barbershopId, instanceName, role } : null;
}

export const shopAllowsPhone: typeof phones.shopAllowsPhone = (shop, phone) =>
  salonScope.getStore() ? true : phones.shopAllowsPhone(shop, phone);

export const isStaffOnlyPhone: typeof phones.isStaffOnlyPhone = (shop, phone) => {
  const scope = salonScope.getStore();
  return scope ? scope.role === "guest" : phones.isStaffOnlyPhone(shop, phone);
};

export const isPlatformInstance = (name: string | undefined) =>
  salonScope.getStore()?.instanceName === name && Boolean(name) ? true : isPlatform(name);

const bodySchema = z.object({
  enabled: z.boolean(),
  ownerPhone: z.string().max(30),
  guestPhone: z.string().max(30).nullish(),
});

function shopId(request: FastifyRequest): string {
  const { barbershopId } = z.object({ barbershopId: z.string().min(1) }).parse(request.params);
  const user = request.user!;
  if (user.role !== "MASTER_ADMIN" && user.barbershopId !== barbershopId) {
    throw new AppError("Acesso negado: você não pertence a este salão", 403);
  }
  return barbershopId;
}

async function view(barbershopId: string) {
  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { evolutionInstanceName: true, salonBot: true },
  });
  return {
    enabled: shop?.salonBot?.enabled ?? false,
    ownerPhone: shop?.salonBot?.ownerPhone ?? "",
    guestPhone: shop?.salonBot?.guestPhone ?? "",
    connected: Boolean(shop?.evolutionInstanceName),
  };
}

export async function getSalonBot(request: FastifyRequest, reply: FastifyReply) {
  reply.send({ success: true, data: await view(shopId(request)) });
}

export async function saveSalonBot(request: FastifyRequest, reply: FastifyReply) {
  const barbershopId = shopId(request);
  const body = bodySchema.parse(request.body);
  // Os dois são opcionais, mas é preciso ao menos um. Sem dono, grava vazio.
  const ownerPhone = body.ownerPhone.trim() ? parseExtraPhone(body.ownerPhone) : "";
  const guestPhone = body.guestPhone?.trim() ? parseExtraPhone(body.guestPhone) : null;
  if (ownerPhone === null) throw new AppError("Confira o número do dono (com DDD)", 400);
  if (body.guestPhone?.trim() && !guestPhone) throw new AppError("Confira o segundo número (com DDD)", 400);
  if (body.enabled && !ownerPhone && !guestPhone) {
    throw new AppError("Informe ao menos um número com DDD", 400);
  }
  if (ownerPhone && ownerPhone === guestPhone) throw new AppError("Os dois números precisam ser diferentes", 400);
  if (body.enabled && !(await view(barbershopId)).connected) {
    throw new AppError("Conecte o WhatsApp do salão antes de ligar o bot", 409);
  }
  const data = { enabled: body.enabled, ownerPhone, guestPhone };
  await prisma.salonBot.upsert({ where: { barbershopId }, create: { barbershopId, ...data }, update: data });
  if (body.enabled) await registerSalonWebhook(`shop-${barbershopId}`);
  reply.send({ success: true, data: await view(barbershopId) });
}
