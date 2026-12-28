import { getCategoryLimit } from "./categoryLimit";
import { loadOutreachConfig } from "./numberLimit";
import { z } from "zod";
import { container } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";
import { isInsideSendWindow, nextSendWindowStart, startOfLocalDay } from "./outreachConfig";
import { getActiveCategory, getOutreachSettings } from "./outreachSettings";
import { outreachQueue, outreachJobId } from "@/shared/infra/queue/outreachQueue";
import { getModuleLogger } from "@/shared/utils/logger";
import { listOwnNumbers, sendScope } from "./outreachNumbers";
import { categoryWhere } from "./outreachScope";
import { recordAttempt } from "./attemptLog";
import { buildOutreachMessage, normalizeLeadPhone } from "./outreachText";

const db = async () => (await import("@/libs/prismaClient")).prisma;
const nextKey = (id: string) => `outreach:next:${id}`;

export const testSendSchema = z.object({
  category: z.string().regex(/^(global|cat-[a-z0-9]{1,20})$/).optional(),
  phone: z.string().max(30),
  kind: z.enum(["first", "followUp"]),
  message: z.string().trim().min(1).max(1_000),
});

export async function recordNextRun(campaignId: string, delayMs: number, reason: string): Promise<void> {
  const value = JSON.stringify({ at: Date.now() + delayMs, reason });
  await getRedisConnection().set(nextKey(campaignId), value, "PX", delayMs + 3_600_000).catch(() => undefined);
}

export async function reconcileSendWindow(): Promise<void> {
  const now = new Date();
  const cfg = await loadOutreachConfig();
  const logger = getModuleLogger("queue:outreach");
  for (const job of await outreachQueue.getDelayed()) {
    const id = job.data.campaignId;
    const raw = await getRedisConnection().get(nextKey(id));
    if (!raw) continue;
    const { reason, at } = JSON.parse(raw);
    const found = await (await db()).outreachCampaign.findUnique({ where: { id }, select: { category: true } });
    const own = await loadOutreachConfig(found?.category ?? "global");
    const open = isInsideSendWindow(now, own);
    const next = open ? now : nextSendWindowStart(now, own);
    if (reason !== "fora da janela de envio" || at <= next.getTime() + 600_000) continue;
    const delay = Math.max(5000, next.getTime() - Date.now());
    await job.changeDelay(delay);
    await recordNextRun(id, delay, open ? "reavaliando horário" : reason);
    logger.info("Horário de divulgação antecipado após mudança de janela");
  }
  const whatsapp = container.resolve<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider");
  for (const channel of [undefined, ...(await listOwnNumbers())]) {
    await whatsapp.isWebhookOk?.(channel)?.catch(() => null);
  }
  const prisma = await db();
  const active = await getActiveCategory();
  const campaigns = await prisma.outreachCampaign.findMany({
    where: { status: "RUNNING" },
    select: { id: true, category: true, sentCount: true, recipientCount: true },
  });
  if (campaigns.length) {
    const provider = container.resolve<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider");
    const { state } = await provider.getInstanceStatus();
    logger.info({ state }, "Conexão de divulgação ao iniciar a fila");
  }
  for (const { id, category, sentCount, recipientCount } of campaigns) {
    const job = await outreachQueue.getJob(outreachJobId(id));
    const raw = await getRedisConnection().get(nextKey(id));
    const sentToday = await prisma.outreachCampaignRecipient.count({
      where: { campaignId: id, status: "SENT", sentAt: { gte: startOfLocalDay(now, cfg) } },
    });
    logger.info(
      {
        state: (await job?.getState()) ?? "missing",
        activeCategory: (category ?? "global") === active,
        sentToday,
        sentCount,
        recipientCount,
        next: raw ? JSON.parse(raw) : null,
      },
      "Situação da campanha de divulgação"
    );
  }
}

export async function getQueueView(channel?: string) {
  const prisma = await db();
  const category = channel ?? (await getActiveCategory());
  const cfg = await loadOutreachConfig(category);
  const scope = await sendScope(category);
  const campaign = await prisma.outreachCampaign.findFirst({
    where: { status: "RUNNING", category },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    select: { id: true, name: true, category: true },
  });
  const include = { lead: { select: { name: true, phone: true } } };

  const failed = await prisma.outreachCampaignRecipient.findMany({
    where: { status: "FAILED", campaign: { status: { in: ["RUNNING", "PAUSED"] }, ...categoryWhere(scope) } },
    orderBy: { attemptedAt: "desc" },
    take: 20,
    include,
  });
  const failures = failed.map((r) => ({ id: r.id, name: r.lead.name, phone: r.lead.phone, error: r.error }));
  if (!campaign) return { campaign: null, nextAt: null, reason: null, pending: 0, upcoming: [], failures };

  const where = { campaignId: campaign.id, status: "PENDING" as const };
  const [rows, pending, sentToday, raw] = await Promise.all([
    prisma.outreachCampaignRecipient.findMany({ where, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 10, include }),
    prisma.outreachCampaignRecipient.count({ where }),
    container.resolve<IOutreachCampaignRepository>("OutreachCampaignRepository").countSentSince(startOfLocalDay(new Date(), cfg), scope),
    getRedisConnection().get(nextKey(campaign.id)).catch(() => null),
  ]);
  const next = raw ? (JSON.parse(raw) as { at: number; reason: string }) : null;

  // Previsão: intervalo médio, respeitando horário, dias e limite diário.
  let time = new Date(Math.max(Date.now(), next?.at ?? 0));
  let day = startOfLocalDay(new Date(), cfg).getTime();
  let count = sentToday;
  const categoryLimit = await getCategoryLimit(category);
  let categoryCount = categoryLimit === null ? 0
    : await container.resolve<IOutreachCampaignRepository>("OutreachCampaignRepository").countSentSince(startOfLocalDay(new Date(), cfg), { category });
  // Com limite zero a categoria não envia: não há previsão.
  const upcoming = (categoryLimit === 0 ? [] : rows).map((r) => {
    if (!isInsideSendWindow(time, cfg)) time = nextSendWindowStart(time, cfg);
    if (startOfLocalDay(time, cfg).getTime() !== day) {
      day = startOfLocalDay(time, cfg).getTime();
      count = 0;
      categoryCount = 0;
    }
    if (count >= cfg.dailyLimit || (categoryLimit !== null && categoryCount >= categoryLimit)) {
      time = nextSendWindowStart(time, cfg);
      day = startOfLocalDay(time, cfg).getTime();
      count = 0;
      categoryCount = 0;
    }
    const item = { id: r.id, name: r.lead.name, phone: r.lead.phone, eta: time.toISOString() };
    count += 1;
    categoryCount += 1;
    time = new Date(time.getTime() + (cfg.minDelayMs + cfg.maxDelayMs) / 2);
    return item;
  });

  return {
    campaign,
    nextAt: next ? new Date(next.at).toISOString() : null,
    reason: next?.reason ?? null,
    pending,
    upcoming,
    failures,
  };
}

/** Devolve um contato que falhou para a fila. O filtro por FAILED impede devolver duas vezes. */
export async function retryRecipient(id: string): Promise<void> {
  const prisma = await db();
  const where = { id, status: "FAILED" as const, campaign: { status: { in: ["RUNNING" as const, "PAUSED" as const] } } };
  const found = await prisma.outreachCampaignRecipient.findFirst({ where, select: { campaignId: true } });
  if (!found) throw new AppError("Este contato não pode mais ser reenviado", 409);
  await prisma.outreachCampaignRecipient.updateMany({ where, data: { status: "PENDING", error: null } });
  await container.resolve<IOutreachCampaignRepository>("OutreachCampaignRepository").refreshCounts(found.campaignId);
}

/** Envio de teste para um número seu: não entra em campanha nem no limite diário. */
export async function sendTest(input: z.infer<typeof testSendSchema>): Promise<{ providerId: string | null }> {
  const phone = normalizeLeadPhone(input.phone);
  if (!phone) throw new AppError("Número inválido. Use DDD + número.", 400);
  const whatsapp = container.resolve<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider");
  if (await whatsapp.isOutboundPaused()) throw new AppError("Os envios estão pausados na plataforma", 409);
  const free = await getRedisConnection().set("outreach:test-lock", "1", "EX", 15, "NX");
  if (!free) throw new AppError("Espere alguns segundos antes de outro teste", 429);

  const first = input.kind === "first";
  const category = input.category ?? (await getActiveCategory());
  const text = buildOutreachMessage(input.message, { name: "" });
  const outcome = await whatsapp.sendMessage({ phone, text, presentation: first, followUp: !first, noWait: true, category });
  await recordAttempt({
    kind: "test", category, phone,
    providerId: outcome.ok ? outcome.providerId : null,
    error: outcome.ok ? null : outcome.error,
  });
  if (!outcome.ok) throw new AppError(`Falha no envio: ${outcome.error}`, 502);
  if (!first && (await getOutreachSettings(category)).extraImages.length) await whatsapp.sendExtraImages?.(phone, category);
  return { providerId: outcome.providerId };
}
