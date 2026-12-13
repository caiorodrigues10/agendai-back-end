/**
 * Configuração da divulgação da plataforma (outreach).
 *
 * Tudo vem de variáveis de ambiente, com padrões CONSERVADORES de propósito:
 * número novo de WhatsApp + disparo para quem nunca falou com você é o cenário
 * de maior risco de banimento. Comece baixo e suba aos poucos.
 *
 * Env:
 *   EVOLUTION_OUTREACH_INSTANCE_NAME — instância Evolution DEDICADA à divulgação
 *   OUTREACH_DAILY_LIMIT             — máx. de envios por dia (padrão 30)
 *   OUTREACH_MIN_DELAY_SECONDS       — intervalo mínimo entre mensagens (padrão 60)
 *   OUTREACH_MAX_DELAY_SECONDS       — intervalo máximo entre mensagens (padrão 180)
 *   OUTREACH_WINDOW_START_HOUR       — hora local que abre a janela (padrão 9)
 *   OUTREACH_WINDOW_END_HOUR         — hora local que fecha a janela (padrão 18)
 *   OUTREACH_SEND_DAYS               — dias da semana, 0=domingo (padrão 1,2,3,4,5)
 *   OUTREACH_UTC_OFFSET_HOURS        — fuso em relação ao UTC (padrão -3, Brasília)
 *   OUTREACH_OPT_OUT_FOOTER          — rodapé obrigatório de descadastro
 *   OUTREACH_BREAKER_FAILURES        — falhas seguidas que pausam a campanha (padrão 5)
 *   OUTREACH_RECONTACT_DAYS          — não reenviar para quem recebeu há menos de N dias (padrão 30)
 *   OUTREACH_WEBHOOK_URL             — URL pública do webhook de entrada (opcional;
 *                                      padrão PUBLIC_API_URL + /api/webhooks/evolution/outreach)
 */

export interface OutreachConfig {
  instanceName: string | null;
  dailyLimit: number;
  minDelayMs: number;
  maxDelayMs: number;
  windowStartHour: number;
  windowEndHour: number;
  sendDays: number[];
  utcOffsetHours: number;
  optOutFooter: string;
  breakerFailures: number;
  recontactDays: number;
}

const HOUR_MS = 3_600_000;

export const DEFAULT_OPT_OUT_FOOTER =
  "Se não quiser receber mais mensagens, responda SAIR.";

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function daysEnv(name: string, fallback: number[]): number[] {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const days = raw
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  return days.length > 0 ? Array.from(new Set(days)) : fallback;
}

export function getOutreachConfig(): OutreachConfig {
  const minSeconds = intEnv("OUTREACH_MIN_DELAY_SECONDS", 60, 20, 3_600);
  const maxSeconds = Math.max(minSeconds, intEnv("OUTREACH_MAX_DELAY_SECONDS", 180, 20, 7_200));
  const startHour = intEnv("OUTREACH_WINDOW_START_HOUR", 9, 0, 23);
  const endHour = Math.max(startHour + 1, intEnv("OUTREACH_WINDOW_END_HOUR", 18, 1, 24));

  return {
    instanceName: process.env.EVOLUTION_OUTREACH_INSTANCE_NAME?.trim() || null,
    dailyLimit: intEnv("OUTREACH_DAILY_LIMIT", 30, 1, 1_000),
    minDelayMs: minSeconds * 1_000,
    maxDelayMs: maxSeconds * 1_000,
    windowStartHour: startHour,
    windowEndHour: endHour,
    sendDays: daysEnv("OUTREACH_SEND_DAYS", [1, 2, 3, 4, 5]),
    utcOffsetHours: intEnv("OUTREACH_UTC_OFFSET_HOURS", -3, -12, 14),
    optOutFooter: process.env.OUTREACH_OPT_OUT_FOOTER?.trim() || DEFAULT_OPT_OUT_FOOTER,
    breakerFailures: intEnv("OUTREACH_BREAKER_FAILURES", 5, 2, 50),
    recontactDays: intEnv("OUTREACH_RECONTACT_DAYS", 30, 0, 365),
  };
}

// ─── Janela de envio (sem DST: o fuso é um deslocamento fixo) ────────────────

function toLocal(date: Date, offsetHours: number): Date {
  return new Date(date.getTime() + offsetHours * HOUR_MS);
}

function fromLocalParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  offsetHours: number
): Date {
  return new Date(Date.UTC(year, month, day, hour) - offsetHours * HOUR_MS);
}

/** Início (00:00 local) do dia local de `now`, como instante UTC. */
export function startOfLocalDay(
  now: Date,
  cfg: Pick<OutreachConfig, "utcOffsetHours">
): Date {
  const local = toLocal(now, cfg.utcOffsetHours);
  return fromLocalParts(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
    0,
    cfg.utcOffsetHours
  );
}

export function isInsideSendWindow(
  now: Date,
  cfg: Pick<OutreachConfig, "utcOffsetHours" | "sendDays" | "windowStartHour" | "windowEndHour">
): boolean {
  const local = toLocal(now, cfg.utcOffsetHours);
  if (!cfg.sendDays.includes(local.getUTCDay())) return false;
  const hour = local.getUTCHours();
  return hour >= cfg.windowStartHour && hour < cfg.windowEndHour;
}

/** Próximo instante em que a janela abre (estritamente depois de `now`). */
export function nextSendWindowStart(
  now: Date,
  cfg: Pick<OutreachConfig, "utcOffsetHours" | "sendDays" | "windowStartHour">
): Date {
  for (let offsetDays = 0; offsetDays <= 8; offsetDays++) {
    const local = toLocal(new Date(now.getTime() + offsetDays * 24 * HOUR_MS), cfg.utcOffsetHours);
    if (!cfg.sendDays.includes(local.getUTCDay())) continue;
    const start = fromLocalParts(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate(),
      cfg.windowStartHour,
      cfg.utcOffsetHours
    );
    if (start.getTime() > now.getTime()) return start;
  }
  return new Date(now.getTime() + 12 * HOUR_MS);
}

/** Intervalo aleatório (com jitter) até o próximo envio. */
export function randomDelayMs(
  cfg: Pick<OutreachConfig, "minDelayMs" | "maxDelayMs">,
  rng: () => number = Math.random
): number {
  const span = cfg.maxDelayMs - cfg.minDelayMs;
  return cfg.minDelayMs + Math.floor(rng() * (span + 1));
}
