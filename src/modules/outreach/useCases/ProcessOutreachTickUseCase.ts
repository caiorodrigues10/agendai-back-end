/**
 * Processa UM "tick" de uma campanha: tenta enviar UMA mensagem e diz ao worker
 * quando voltar. Proteções (todas para não derrubar o número):
 *   - só envia dentro da janela (dias/horas comerciais);
 *   - limite diário da categoria (definido no painel);
 *   - intervalo automático entre mensagens (horário restante / limite restante);
 *   - só envia com a instância de divulgação conectada;
 *   - confere se o número tem WhatsApp antes de enviar;
 *   - respeita descadastro (SAIR) e não recontacta quem recebeu há pouco;
 *   - pausa a campanha sozinha após N falhas seguidas (disjuntor);
 *   - respeita a pausa global de envios da plataforma.
 */
import { loadOutreachConfig } from "../services/numberLimit";
import { inject, injectable } from "tsyringe";
import { getModuleLogger } from "@/shared/utils/logger";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import type { IOutreachRecipientWithLead, OutreachTickResult } from "../dtos/IOutreachDTO";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";
import type { IOutreachLeadRepository } from "../repositories/IOutreachLeadRepository";
import {
  
  isInsideSendWindow,
  nextSendWindowStart,
  startOfLocalDay,
  type OutreachConfig,
} from "../services/outreachConfig";
import { getActiveCategory, getOutreachSettings } from "../services/outreachSettings";
import { hasOwnNumber, sendScope } from "../services/outreachNumbers";
import { paceMs } from "../services/pacing";
import { buildOutreachMessage } from "../services/outreachText";
import { safeText } from "../services/outreachLog";

const logger = getModuleLogger("outreach:tick");

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MAX_SKIPS_PER_TICK = 50;

/** Erros que não são culpa do destinatário: tenta de novo mais tarde. */
const TRANSIENT_ERRORS = new Set([
  "QUOTA_EXCEEDED",
  "OUTBOUND_PAUSED",
  "CHANNEL_NOT_CONFIGURED",
  "EVOLUTION_UNAVAILABLE",
]);

const done = (reason: string): OutreachTickResult => ({ action: "done", reason });

/** Espera até a próxima janela, com uma folga aleatória para não começar em ponto. */
const untilNextWindow = (now: Date, cfg: OutreachConfig) =>
  nextSendWindowStart(now, cfg).getTime() - now.getTime() + jitter(10 * MINUTE_MS);

const later = (delayMs: number, reason: string): OutreachTickResult => ({
  action: "reschedule",
  delayMs: Math.max(5_000, Math.floor(delayMs)),
  reason,
});

async function persist(write: () => Promise<unknown>, attempts = 3): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await write();
      return;
    } catch (err) {
      if (attempt >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
    }
  }
}

const jitter = (maxMs: number): number => Math.floor(Math.random() * maxMs);

/** Um envio por vez em cada número; números diferentes enviam em paralelo. */
const busyChannels = new Set<string>();

type NextRecipient = IOutreachRecipientWithLead | "MORE" | null;

async function firstMessageFor(campaignMessage: string, category: string): Promise<string> {
  const s = await getOutreachSettings(category);
  return s.firstMessage ? s.firstMessage : campaignMessage;
}

@injectable()
export class ProcessOutreachTickUseCase {
  constructor(
    @inject("OutreachCampaignRepository")
    private campaigns: IOutreachCampaignRepository,
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider,
    @inject("OutreachLeadRepository")
    private leads?: IOutreachLeadRepository
  ) {}

  async execute(campaignId: string, now: Date = new Date()): Promise<OutreachTickResult> {
    const campaign = await this.campaigns.findById(campaignId);
    if (!campaign) return done("campanha inexistente");
    if (campaign.status !== "RUNNING") return done(`campanha ${campaign.status}`);

    const cfg = await loadOutreachConfig(campaign.category ?? "global");
    if (!cfg.instanceName) {
      await this.campaigns.pause(campaignId, "Instância de divulgação não configurada");
      return done("instância não configurada");
    }

    if (await this.whatsapp.isOutboundPaused()) {
      return later(15 * MINUTE_MS, "envios pausados globalmente");
    }

    const category = campaign.category ?? "global";
    const own = await hasOwnNumber(category);
    const channel = own ? category : "main";
    if (busyChannels.has(channel)) return later(5_000 + jitter(2_000), "número ocupado com outro envio");
    busyChannels.add(channel);
    try {
      return await this.sendNext(campaign, category, own, cfg, now);
    } finally {
      busyChannels.delete(channel);
    }
  }

  private async sendNext(
    campaign: { id: string; message: string },
    category: string,
    own: boolean,
    cfg: OutreachConfig,
    now: Date
  ): Promise<OutreachTickResult> {
    const campaignId = campaign.id;
    if (!isInsideSendWindow(now, cfg)) {
      return later(untilNextWindow(now, cfg), "fora da janela de envio");
    }

    // Só o limite da categoria vale. Recomeça na próxima janela; mudar o limite acorda antes.
    const sentToday = await this.campaigns.countSentSince(startOfLocalDay(now, cfg), { category });
    if (sentToday >= cfg.dailyLimit) {
      return later(untilNextWindow(now, cfg), "limite diário da categoria atingido");
    }

    // Conferido a partir do último envio, para valer também o que acabou de ser salvo no painel.
    const lastAt = await this.campaigns.findLastSentAt?.(category);
    if (lastAt && lastAt >= startOfLocalDay(now, cfg)) {
      const due = lastAt.getTime() + paceMs(cfg, lastAt, sentToday);
      if (due > now.getTime()) return later(due - now.getTime(), "próximo envio");
    }

    const instance = await this.whatsapp.getInstanceStatus(own ? category : undefined);
    if (instance.state !== "open") {
      logger.warn({ campaignId, state: instance.state }, "Instância de divulgação não está conectada");
      return later(10 * MINUTE_MS, `instância ${instance.state}`);
    }

    if (!own && category !== (await getActiveCategory())) return later(MINUTE_MS, "categoria parada");

    const wait = await this.whatsapp.acquireSendSlot(cfg.minDelayMs, category);
    if (wait > 0) return later(wait + 1_000 + jitter(5_000), "intervalo mínimo entre envios");

    const next = await this.claimNextRecipient(campaignId, cfg, now);
    if (next === "MORE") {
      await this.whatsapp.releaseSendSlot(category);
      return later(1_000, "mais destinatários a avaliar");
    }
    if (!next) {
      await this.whatsapp.releaseSendSlot(category);
      await this.campaigns.refreshCounts(campaignId);
      // Modo contínuo: a campanha fica ligada e puxa os contatos cadastrados depois do início.
      if (this.leads && process.env.OUTREACH_CONTINUOUS?.trim() !== "false") {
        const ids = await this.leads.findEligibleIds({ limit: 5_000, category });
        if (ids.length > 0) await this.campaigns.addRecipients(campaignId, ids);
        const added = await this.campaigns.findNextPendingRecipient(campaignId);
        return later(added ? 1_000 : 10 * MINUTE_MS, added ? "novos contatos" : "aguardando novos contatos");
      }
      await this.campaigns.complete(campaignId);
      return done("sem destinatários pendentes");
    }

    // Número sem WhatsApp: pula sem gastar envio.
    const recipientCheck = await this.checkRecipientNumber(next.lead.phone, campaignId, next.id, category);
    const existence = recipientCheck.map;
    if (recipientCheck.unresolved) {
      return later(15_000, "destinatário aguardando confirmação da Evolution");
    }
    logger.info(
      { campaignId, recipientId: next.id, leadId: next.lead.id, exists: existence?.get(next.lead.phone) ?? null },
      "Destinatário automático validado"
    );
    if (existence?.get(next.lead.phone) === false) {
      await this.campaigns.markRecipientInvalidNumber(next.id, next.lead.id);
      await this.campaigns.refreshCounts(campaignId);
      await this.whatsapp.releaseSendSlot(category);
      return later(10_000 + jitter(10_000), "número sem WhatsApp");
    }

    const text = buildOutreachMessage(await firstMessageFor(campaign.message, category), { name: next.lead.name });
    const outcome = await this.whatsapp.sendMessage({
      phone: next.lead.phone,
      text,
      presentation: true,
      category,
    });

    logger.info(
      {
        campaignId,
        recipientId: next.id,
        leadId: next.lead.id,
        ok: outcome.ok,
        providerId: outcome.ok ? outcome.providerId : undefined,
        errorCode: outcome.ok ? undefined : outcome.errorCode,
        error: outcome.ok ? undefined : safeText(outcome.error),
      },
      "Resultado do envio automático"
    );

    if (outcome.ok) {
      // A mensagem já saiu: insiste em gravar antes de desistir.
      await persist(() => this.campaigns.markRecipientSent({
        recipientId: next.id,
        leadId: next.lead.id,
        providerId: outcome.providerId,
        sentAt: now,
        leadWasNew: next.lead.status === "NEW",
      }));
      await this.campaigns.refreshCounts(campaignId);
      const pace = paceMs(cfg, now, sentToday + 1);
      return later(pace + jitter(Math.min(60_000, pace / 20)), "próximo envio");
    }

    // Falha transitória: devolve para a fila e tenta daqui a pouco.
    if (TRANSIENT_ERRORS.has(outcome.errorCode) || /^EVOLUTION_HTTP_5\d\d$/.test(outcome.errorCode)) {
      await this.campaigns.releaseRecipient(next.id, outcome.error);
      await this.whatsapp.releaseSendSlot(category);
      logger.warn({ campaignId, errorCode: outcome.errorCode }, "Falha transitória no envio de divulgação");
      return later(15 * MINUTE_MS, `falha transitória (${outcome.errorCode})`);
    }

    // Aceita sem confirmação pode ter saído: não volta para a fila, para não chegar duas vezes.
    const code = outcome.errorCode === "EVOLUTION_UNCONFIRMED" ? "SEM_CONFIRMACAO" : outcome.errorCode;
    await this.campaigns.markRecipientFailed(next.id, `${code}: ${outcome.error}`, outcome.providerId);
    await this.campaigns.refreshCounts(campaignId);

    if (await this.breakerTripped(campaignId, cfg)) {
      await this.campaigns.pause(
        campaignId,
        `${cfg.breakerFailures} falhas seguidas — verifique a instância/número antes de retomar`
      );
      logger.warn({ campaignId }, "Campanha de divulgação pausada automaticamente (disjuntor)");
      return done("disjuntor acionado");
    }

    return later(paceMs(cfg, now, sentToday), "próximo envio após falha");
  }

  private async checkRecipientNumber(
    phone: string,
    campaignId: string,
    recipientId: string,
    category: string
  ): Promise<{ map: Map<string, boolean> | null; unresolved: boolean }> {
    const first = await this.whatsapp.checkNumbers([phone], category);
    if (first?.has(phone)) return { map: first, unresolved: false };

    // A number that was just checked may still be missing from Evolution's
    // local cache. Give Baileys a short window to create the JID before the
    // campaign sends an image and the API returns an ambiguous 2xx response.
    logger.warn({ campaignId, recipientId }, "Número ainda não confirmado pela Evolution, repetindo consulta");
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const second = await this.whatsapp.checkNumbers([phone], category);
    if (second?.has(phone)) return { map: second, unresolved: false };

    await this.campaigns.releaseRecipient(recipientId, "Evolution ainda não confirmou o destinatário");
    await this.whatsapp.releaseSendSlot(category);
    logger.warn({ campaignId, recipientId }, "Destinatário não confirmado pela Evolution");
    return { map: second, unresolved: true };
  }

  /** Várias falhas seguidas = sinal de problema na linha. */
  private async breakerTripped(campaignId: string, cfg: OutreachConfig): Promise<boolean> {
    const recent = await this.campaigns.findRecentAttemptStatuses(campaignId, cfg.breakerFailures);
    return recent.length === cfg.breakerFailures && recent.every((status) => status === "FAILED");
  }

  private async claimNextRecipient(
    campaignId: string,
    cfg: OutreachConfig,
    now: Date
  ): Promise<NextRecipient> {
    const recontactSince =
      cfg.recontactDays > 0 ? new Date(now.getTime() - cfg.recontactDays * DAY_MS) : null;

    for (let i = 0; i < MAX_SKIPS_PER_TICK; i++) {
      const candidate = await this.campaigns.findNextPendingRecipient(campaignId);
      if (!candidate) return null;

      const skipReason = this.skipReason(candidate, recontactSince);
      if (skipReason) {
        await this.campaigns.markRecipientSkipped(candidate.id, skipReason);
        continue;
      }

      if (await this.campaigns.claimRecipient(candidate.id, now)) return candidate;
    }
    return "MORE";
  }

  private skipReason(candidate: IOutreachRecipientWithLead, recontactSince: Date | null): string | null {
    switch (candidate.lead.status) {
      case "OPTED_OUT":
        return "Lead pediu para não receber mensagens";
      case "INVALID":
        return "Número sem WhatsApp";
      case "REPLIED":
        return "Lead já respondeu — atendimento humano";
      default:
        break;
    }
    if (recontactSince && candidate.lead.lastContactedAt && candidate.lead.lastContactedAt > recontactSince) {
      return "Contatado recentemente";
    }
    return null;
  }
}
