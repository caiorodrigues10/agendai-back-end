import { groupByArea, loadAreaByService } from "./areaSummary";
import { revenueByArea } from "@/modules/profit/areaRevenue";
import { shopDayRange } from "@/modules/financial/ledger/shopTime";
import dayjs from "dayjs";
import type { BusinessSegment } from "@prisma/client";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import { OwnerBotRepository } from "./ownerBotRepository";
import { hasOwnerBotAccess } from "./ownerBotSubscription";
import { createOwnerBotActions, type OwnerBotActions } from "./ownerBotActions";
import type { OwnerBotMessenger } from "./ownerBotMessenger";
import { EvolutionOwnerBotMessenger } from "./ownerBotMessenger";
import { getShopTimezone } from "@/modules/financial/ledger/shopTime";
import { maskPhone } from "./messages";
import { normalizeText } from "./dateParser";
import { getModuleLogger } from "@/shared/utils/logger";
import { formatBRL } from "./commands/money";
import { getBusinessSegment } from "@/shared/segments/segmentCache";
import { getOwnerBotLabels, getOwnerBotSegmentProfile } from "./segmentProfiles";
import { isModuleEnabled } from "@/shared/segments/segmentGate";
import { ownerBotSafeLogError } from "./ownerBotPrivacy";
import {
  evaluateBarbershopAccess,
  type BarbershopAccessDecision,
} from "@/shared/services/barbershopAccessPolicy";

dayjs.extend(utc);
dayjs.extend(timezone);

/**
 * Push proativo do assistente: briefing de manhã e resumo de noite.
 *
 * Só envia para números dono vinculados, respeitando as preferências por
 * salão (briefingEnabled/summaryEnabled) e a hora no fuso do salão.
 * Idempotente por dia via lastBriefingAt/lastSummaryAt.
 */

const logger = getModuleLogger("owner-bot:push");

/**
 * O cron roda a cada poucos minutos. O push fica elegível a partir da hora
 * configurada (não precisa coincidir com o minuto exato); a deduplicação
 * diária (`lastBriefingAt`/`lastSummaryAt`) garante um único envio.
 */
function isScheduledTimeReached(scheduled: string, nowHHmm: string): boolean {
  const toMinutes = (value: string) => {
    const [h, m] = value.split(":").map(Number);
    return h * 60 + m;
  };
  return toMinutes(nowHHmm) >= toMinutes(scheduled);
}

export type OwnerBotPushDeps = {
  repo?: OwnerBotRepository;
  messenger?: OwnerBotMessenger;
  actions?: OwnerBotActions;
  loadAreas?: typeof loadAreaByService;
  loadAreaRevenue?: typeof revenueByArea;
  hasAccess?: (barbershopId: string) => Promise<boolean>;
  now?: () => Date;
  getTimezone?: (barbershopId: string) => Promise<string>;
  /** Segmento do estabelecimento (vocabulário e gate do resumo). */
  getSegment?: (barbershopId: string) => Promise<BusinessSegment | null>;
  /** Revalida assinatura/trial/grant e CPF do owner destinatário. */
  evaluateAccess?: (input: {
    barbershopId: string;
    userId?: string | null;
    role?: string | null;
    requirements?: Array<"SUBSCRIPTION" | "DASHBOARD" | "PRODUCTS_INVENTORY">;
    now?: Date;
  }) => Promise<BarbershopAccessDecision>;
};

type PushPreferenceRow = {
  barbershop?: { timezone: string | null };
  barbershopId: string;
  briefingEnabled: boolean;
  briefingTime: string;
  summaryEnabled: boolean;
  summaryTime: string;
  lastBriefingAt?: Date | null;
  lastSummaryAt?: Date | null;
};

export class OwnerBotPushService {
  private repo: OwnerBotRepository;
  private messenger: OwnerBotMessenger;
  private actions: OwnerBotActions;
  private loadAreas: typeof loadAreaByService;
  private loadAreaRevenue: typeof revenueByArea;
  private hasAccess: (barbershopId: string) => Promise<boolean>;
  private now: () => Date;
  private getTimezone: (barbershopId: string) => Promise<string>;
  private getSegment: (barbershopId: string) => Promise<BusinessSegment | null>;
  private evaluateAccess: NonNullable<OwnerBotPushDeps["evaluateAccess"]>;

  constructor(deps: OwnerBotPushDeps = {}) {
    this.repo = deps.repo ?? new OwnerBotRepository();
    this.messenger = deps.messenger ?? new EvolutionOwnerBotMessenger();
    this.actions = deps.actions ?? createOwnerBotActions();
    this.loadAreas = deps.loadAreas ?? loadAreaByService;
    this.loadAreaRevenue = deps.loadAreaRevenue ?? revenueByArea;
    this.hasAccess = deps.hasAccess ?? hasOwnerBotAccess;
    this.now = deps.now ?? (() => new Date());
    this.getTimezone = deps.getTimezone ?? getShopTimezone;
    this.getSegment = deps.getSegment ?? getBusinessSegment;
    this.evaluateAccess = deps.evaluateAccess ?? evaluateBarbershopAccess;
  }

  /**
   * Varre as preferências ativas e envia briefing/resumo para quem está na
   * hora certa no fuso do salão. Idempotente por dia (lastBriefingAt).
   */
  async runDuePushes(): Promise<{ briefing: number; summary: number; skipped: number }> {
    const prefs = (await this.repo.listEnabledPreferences()) as PushPreferenceRow[];
    let briefing = 0;
    let summary = 0;
    let skipped = 0;

    for (const row of prefs) {
      try {
        const timezone = row.barbershop?.timezone || (await this.getTimezone(row.barbershopId));
        const local = dayjs(this.now()).tz(timezone);
        const hour = local.format("HH:mm");
        const localDay = local.format("YYYY-MM-DD");

        const briefingDue =
          row.briefingEnabled &&
          isScheduledTimeReached(row.briefingTime, hour) &&
          !this.sentToday(row.lastBriefingAt, localDay, timezone);
        const summaryDue =
          row.summaryEnabled &&
          isScheduledTimeReached(row.summaryTime, hour) &&
          !this.sentToday(row.lastSummaryAt, localDay, timezone);

        if (!briefingDue && !summaryDue) {
          skipped += 1;
          continue;
        }

        if (!(await this.hasAccess(row.barbershopId))) {
          skipped += 1;
          continue;
        }

        // Só marca como enviado quando o provedor confirmou para todos os
        // números; falha deixa desmarcado e o próximo tick tenta de novo.
        if (briefingDue) {
          const sent = await this.sendBriefing(row.barbershopId, timezone);
          if (sent) {
            briefing += 1;
            await this.repo.markPushSent(row.barbershopId, "briefing", this.now());
          }
        }

        if (summaryDue) {
          const sent = await this.sendSummary(row.barbershopId, timezone);
          if (sent) {
            summary += 1;
            await this.repo.markPushSent(row.barbershopId, "summary", this.now());
          }
        }
      } catch (err) {
        logger.warn(
          { err: ownerBotSafeLogError(err), barbershopId: row.barbershopId },
          "Falha ao enviar push do assistente"
        );
        skipped += 1;
      }
    }

    return { briefing, summary, skipped };
  }

  /** Segmento do salão; falha de leitura não impede o push (vocabulário padrão). */
  private async resolveSegment(barbershopId: string): Promise<BusinessSegment | null> {
    try {
      return await this.getSegment(barbershopId);
    } catch {
      return null;
    }
  }

  private sentToday(lastAt: Date | null | undefined, localDay: string, timezone: string): boolean {
    if (!lastAt) return false;
    return dayjs(lastAt).tz(timezone).format("YYYY-MM-DD") === localDay;
  }

  /** Falha ao ler as modalidades não impede o resumo. */
  private async areasOf(barbershopId: string) {
    try {
      return await this.loadAreas(barbershopId);
    } catch {
      return new Map() as Awaited<ReturnType<typeof loadAreaByService>>;
    }
  }

  private async sendBriefing(barbershopId: string, timezone: string): Promise<boolean> {
    const today = dayjs(this.now()).tz(timezone).format("YYYY-MM-DD");
    const appointments = await this.actions.listAppointments(barbershopId, today);
    const active = appointments.filter((item) => item.status !== "CANCELLED");

    const segment = await this.resolveSegment(barbershopId);
    const profile = getOwnerBotSegmentProfile(segment);
    const unit = profile.vocabulary.ticketUnit;
    const hearings = countHearings(active, profile.vocabulary.hearingKeywords);

    const countText = `${active.length} ${active.length === 1 ? unit : `${unit}s`}`;
    const hearingText =
      profile.vocabulary.hearingNoun && hearings > 0
        ? ` e ${hearings} ${hearings === 1 ? profile.vocabulary.hearingNoun : `${profile.vocabulary.hearingNoun}s`}`
        : "";

    const lines = [`Bom dia! ☀️ Hoje você tem ${countText}${hearingText}.`];
    if (active.length) {
      lines.push("");
      const shown = active.slice(0, 10);
      const line = (item: (typeof shown)[number]) =>
        `• ${item.time} — ${item.customerName}${item.serviceName ? ` (${item.serviceName})` : ""}`;
      const areas = await this.areasOf(barbershopId);
      const groups = groupByArea(shown, (item) => areas.get(item.serviceId ?? ""));
      if (groups) {
        for (const group of groups) lines.push(`*${group.label}*`, ...group.items.map(line));
      } else {
        lines.push(...shown.map(line));
      }
      if (active.length > 10) lines.push(`… e mais ${active.length - 10}.`);
    } else {
      lines.push('Agenda livre. Quer encaixar alguém? Me chame com "agendar".');
    }

    lines.push("", 'Ver vagas: "horários livres" · Ver o dia: "agenda"');
    return this.sendToOwners(barbershopId, lines.join("\n"));
  }

  private async sendSummary(barbershopId: string, timezone: string): Promise<boolean> {
    const today = dayjs(this.now()).tz(timezone).format("YYYY-MM-DD");
    const figures = await this.actions.dayFigures(barbershopId, today);
    const total = figures.cashReceived + figures.pixReceived + figures.cardReceived;

    const segment = await this.resolveSegment(barbershopId);
    const labels = getOwnerBotLabels(segment);
    const revenueLabel = labels.revenue ?? "Faturamento";

    const lines = [
      "Resumo do dia 🌙",
      `• ${revenueLabel}: ${formatBRL(total)}`,
      `• Dinheiro: ${formatBRL(figures.cashReceived)} · Pix: ${formatBRL(figures.pixReceived)} · Cartão: ${formatBRL(figures.cardReceived)}`,
      `• Despesas: ${formatBRL(figures.expenses)}`,
    ];

    // Comissão por atendimento não existe onde o gate do segmento a remove.
    if (isModuleEnabled(segment, "commissions")) {
      lines.push(`• Comissões: ${formatBRL(figures.commissions)}`);
    }

    const areas = await this.areasOf(barbershopId);
    if (areas.size) {
      const done = (await this.actions.listAppointments(barbershopId, today)).filter(
        (item) => item.status !== "CANCELLED" && item.status !== "NO_SHOW"
      );
      const groups = groupByArea(done, (item) => areas.get(item.serviceId ?? ""));
      if (groups) {
        lines.push(`• Agendamentos: ${groups.map((g) => `${g.label} ${g.items.length}`).join(" · ")}`);
      }
    }

    try {
      const rows = await this.loadAreaRevenue(barbershopId, shopDayRange(today, timezone));
      if (rows.length) {
        lines.push("", "Serviços concluídos por modalidade:");
        lines.push(...rows.map((row) => `• ${row.label}: ${formatBRL(row.revenue)} (${row.count})`));
      }
    } catch (err) {
      logger.warn({ err: ownerBotSafeLogError(err), barbershopId }, "Falha no faturamento por modalidade");
    }

    lines.push("", 'Ficou atendimento aberto? Envie "encerrar todas".');

    return this.sendToOwners(barbershopId, lines.join("\n"));
  }

  private async sendToOwners(barbershopId: string, text: string): Promise<boolean> {
    const recipients = await this.repo.findActiveOwnerRecipientsByShop(barbershopId);
    if (!recipients.length) return false;

    const eligible: string[] = [];
    const seenPhones = new Set<string>();
    for (const recipient of recipients) {
      const phone = recipient.normalizedPhone.trim();
      if (!phone || seenPhones.has(phone)) continue;
      seenPhones.add(phone);

      try {
        // O gate por salão não conhece o CPF. No push, cada destinatário
        // precisa ser revalidado como o owner real antes de receber agenda
        // ou dados financeiros.
        const access = await this.evaluateAccess({
          barbershopId,
          userId: recipient.userId,
          role: "OWNER",
          requirements: ["SUBSCRIPTION"],
          now: this.now(),
        });
        if (!access.allowed) {
          logger.warn(
            { barbershopId, userId: recipient.userId, code: access.code },
            "Push do assistente bloqueado para o destinatário"
          );
          continue;
        }
        eligible.push(phone);
      } catch (err) {
        logger.warn(
          {
            err: ownerBotSafeLogError(err),
            barbershopId,
            userId: recipient.userId,
          },
          "Falha ao revalidar acesso do destinatário do push"
        );
      }
    }
    if (!eligible.length) return false;

    let allSent = true;
    for (const phone of eligible) {
      try {
        const sent = await this.messenger.send(phone, text);
        if (!sent) {
          allSent = false;
          logger.warn({ phone: maskPhone(phone) }, "Push do assistente não enviado");
        }
      } catch (err) {
        allSent = false;
        logger.warn(
          { err: ownerBotSafeLogError(err), phone: maskPhone(phone) },
          "Erro ao enviar push do assistente"
        );
      }
    }
    return allSent;
  }
}

/** Roda uma vez (usado pelo cron). */
export async function runOwnerBotPushes(): Promise<{
  briefing: number;
  summary: number;
  skipped: number;
}> {
  const service = new OwnerBotPushService();
  return service.runDuePushes();
}

/**
 * Quantas audiências há no dia — pelo nome do atendimento ("Audiência
 * preliminar", "Audiência de conciliação"). O briefing do escritório conta
 * isso no vocabulário do segmento.
 */
function countHearings(
  appointments: Array<{ serviceName?: string | null }>,
  hearingKeywords?: string[]
): number {
  if (!hearingKeywords?.length) return 0;
  return appointments.filter((item) => {
    const name = normalizeText(item.serviceName ?? "");
    return hearingKeywords.some((keyword) => name.includes(normalizeText(keyword)));
  }).length;
}
