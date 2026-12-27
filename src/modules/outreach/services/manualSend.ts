/**
 * Envio direto para um número, fora de campanha. Diferente do teste, o contato é
 * salvo: assim o "quero" e o "SAIR" dele funcionam como nos envios automáticos.
 */
import { z } from "zod";
import { container } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import { getOutreachConfig, startOfLocalDay } from "./outreachConfig";
import { hasOwnNumber } from "./outreachNumbers";
import { buildOutreachMessage, normalizeLeadPhone, phoneVariants } from "./outreachText";

const db = async () => (await import("@/libs/prismaClient")).prisma;
const DAY_MS = 86_400_000;

export const manualSendSchema = z.object({
  category: z.string().regex(/^(global|cat-[a-z0-9]{1,20})$/),
  phone: z.string().max(30),
  name: z.string().trim().max(160).optional(),
  message: z.string().trim().min(1).max(1_000),
  force: z.boolean().optional(),
});

export async function sendManual(input: z.infer<typeof manualSendSchema>): Promise<{ providerId: string }> {
  const phone = normalizeLeadPhone(input.phone);
  if (!phone) throw new AppError("Número inválido. Use DDD + número.", 400);
  const { category, name } = input;
  const cfg = getOutreachConfig();
  const whatsapp = container.resolve<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider");
  if (await whatsapp.isOutboundPaused()) throw new AppError("Os envios estão pausados na plataforma", 409);

  const prisma = await db();
  const lead = await prisma.outreachLead.findFirst({ where: { phone: { in: phoneVariants(phone) } } });
  if (lead?.status === "OPTED_OUT") throw new AppError("Essa pessoa pediu para não receber mensagens", 409);
  const last = lead?.lastContactedAt;
  if (!input.force && last && Date.now() - last.getTime() < cfg.recontactDays * DAY_MS) {
    throw new AppError(`Esse número já recebeu mensagem em ${last.toLocaleDateString("pt-BR")}`, 409);
  }
  if ((await whatsapp.getInstanceStatus(category)).state !== "open") {
    throw new AppError("O WhatsApp desta categoria não está conectado", 409);
  }
  if ((await whatsapp.checkNumbers([phone], category))?.get(phone) === false) {
    throw new AppError("Esse número não tem WhatsApp", 400);
  }

  const redis = getRedisConnection();
  if (!(await redis.set(`outreach:manual-lock:${phone}`, "1", "EX", 30, "NX"))) {
    throw new AppError("Acabamos de enviar para esse número. Espere alguns segundos.", 429);
  }
  // Teto próprio por número, para o envio manual não virar disparo em massa.
  const day = startOfLocalDay(new Date(), cfg).toISOString().slice(0, 10);
  const counter = `outreach:manual:${(await hasOwnNumber(category)) ? category : "main"}:${day}`;
  const used = await redis.incr(counter);
  await redis.expire(counter, 2 * 86_400);
  if (used > cfg.dailyLimit) throw new AppError("Limite de envios manuais de hoje atingido neste número", 429);

  const outcome = await whatsapp.sendMessage({
    phone,
    text: buildOutreachMessage(input.message, { name }),
    presentation: true,
    noWait: true,
    category,
  });
  if (!outcome.ok || !outcome.providerId) {
    await redis.del(`outreach:manual-lock:${phone}`);
    await redis.decr(counter);
    throw new AppError(`Não foi enviada: ${outcome.ok ? "sem confirmação da Evolution" : outcome.error}`, 502);
  }

  const now = new Date();
  if (!lead) {
    await prisma.outreachLead.create({
      data: { phone, category, name: name || null, source: "envio manual", status: "SENT", lastContactedAt: now },
    });
  } else {
    const fresh = lead.status === "NEW" || lead.status === "INVALID";
    await prisma.outreachLead.update({
      where: { id: lead.id },
      data: { category, lastContactedAt: now, ...(name ? { name } : {}), ...(fresh ? { status: "SENT" as const } : {}) },
    });
    // Evita que uma campanha mande de novo para quem acabou de receber.
    await prisma.outreachCampaignRecipient.updateMany({
      where: { leadId: lead.id, status: "PENDING" },
      data: { status: "SKIPPED", error: "Recebeu por envio manual" },
    });
  }
  return { providerId: outcome.providerId };
}
