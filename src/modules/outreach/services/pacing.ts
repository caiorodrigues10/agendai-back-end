/**
 * Intervalo automático: o horário inteiro do dia dividido pelo limite.
 * Começar no meio do dia não apressa os envios; o que não couber não sai hoje.
 */
import type { OutreachConfig } from "./outreachConfig";

/** Piso de segurança contra bloqueio do número. */
export const MIN_GAP_MS = 60_000;

export function paceMs(cfg: Pick<OutreachConfig, "windowStartHour" | "windowEndHour" | "dailyLimit">): number {
  const windowMs = (cfg.windowEndHour - cfg.windowStartHour) * 3_600_000;
  return Math.max(MIN_GAP_MS, Math.floor(windowMs / Math.max(1, cfg.dailyLimit)));
}
