/**
 * Envio direto para um número, fora de campanha. Diferente do teste, o contato é
 * salvo: assim o "quero" e o "SAIR" dele funcionam como nos envios automáticos.
 */
import { getCategoryLimit } from "./categoryLimit";
import { z } from "zod";
import { container } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import { getOutreachConfig, startOfLocalDay } from "./outreachConfig";
import { instanceNameFor, sendScope } from "./outreachNumbers";
import { getModuleLogger } from "@/shared/utils/logger";
import { maskPhone, safeText } from "./outreachLog";
import { reportError } from "./errorLog";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";
import { buildOutreachMessage, normalizeLeadPhone, phoneVariants } from "./outreachText";

const db = async () => (await import("@/libs/prismaClient")).prisma;
const DAY_MS = 86_400_000;
const logger = getModuleLogger("outreach:manual");

export const manualSendSchema = z.object({
  category: z.string().regex(/^(global|cat-[a-z0-9]{1,20})$/),
  phone: z.string().max(30),
  name: z.string().trim().max(160).optional(),
  message: z.string().trim().min(1).max(1_000),
  force: z.boolean().optional(),
});

export async function sendManual(input: z.infer<typeof manualSendSchema>): Promise<{ providerId: string }> {
  const context = { category: input.category, instance: await instanceNameFor(input.category), phone: maskPhone(input.phone) };
  logger.info(context, "Envio direto solicitado");
  try {
    const result = await dispatchManual(input);
    logger.info({ ...context, providerId: result.providerId }, "Envio direto aceito pela Evolution");
    return result;
  } catch (err) {
    logger.warn({ ...context, reason: safeText(err instanceof Error ? err.message : String(err)) }, "Envio direto não realizado");
    throw err;
  }
}

async function dispatchManual(input: z.infer<typeof manualSendSchema>): Promise<{ providerId: string }> {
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
  // Reserva a vaga antes de enviar; o limite diário soma campanhas e envios diretos.
  const row = await prisma.outreachManualSend.create({ data: { category, phone, name: name || null } });
  const campaigns = container.resolve<IOutreachCampaignRepository>("OutreachCampaignRepository");
  const since = startOfLocalDay(new Date(), cfg);
  const release = async (message: string): Promise<never> => {
    await prisma.outreachManualSend.delete({ where: { id: row.id } });
    await redis.del(`outreach:manual-lock:${phone}`).catch(() => undefined);
    throw new AppError(message, 429);
  };
  if ((await campaigns.countSentSince(since, await sendScope(category))) > cfg.dailyLimit) {
    await release("Limite de hoje atingido neste número (campanhas e envios diretos somam)");
  }
  const categoryLimit = await getCategoryLimit(category);
  if (categoryLimit !== null && (await campaigns.countSentSince(since, { category })) > categoryLimit) {
    await release("Limite de hoje desta categoria atingido");
  }

  const outcome = await whatsapp
    .sendMessage({
      phone,
      text: buildOutreachMessage(input.message, { name }),
      presentation: true,
      noWait: true,
      category,
    })
    .catch((err: unknown) => ({ ok: false as const, errorCode: "SEND_FAILED", error: err instanceof Error ? err.message : "Falha ao enviar" }));
  if (!outcome.ok || !outcome.providerId) {
    const error = outcome.ok ? "sem confirmação da Evolution" : outcome.error;
    // Sem confirmação pode ter saído: continua contando no limite.
    const unconfirmed = outcome.ok || outcome.errorCode === "EVOLUTION_UNCONFIRMED";
    await prisma.outreachManualSend.update({ where: { id: row.id }, data: { status: unconfirmed ? "PENDING" : "ERROR", error } });
    await redis.del(`outreach:manual-lock:${phone}`).catch(() => undefined);
    throw new AppError(`Não foi enviada: ${error}`, 502);
  }
  try {
    await prisma.outreachManualSend.update({ where: { id: row.id }, data: { providerId: outcome.providerId } });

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
  } catch (err) {
    // Se isso virasse erro na tela, a pessoa reenviaria e chegaria duas vezes.
    await reportError("banco", `Mensagem enviada, mas não foi possível atualizar o cadastro: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { providerId: outcome.providerId };
}
