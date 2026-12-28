/**
 * Intervalo automático: divide o que resta do horário pelo que resta do limite.
 * É recalculado a cada envio e sempre que o horário ou o limite mudam.
 */
import { startOfLocalDay, type OutreachConfig } from "./outreachConfig";

/** Piso de segurança contra bloqueio do número. */
export const MIN_GAP_MS = 60_000;

export function paceMs(cfg: OutreachConfig, from: Date, sentToday: number): number {
  const end = startOfLocalDay(from, cfg).getTime() + cfg.windowEndHour * 3_600_000;
  const remaining = Math.max(0, cfg.dailyLimit - sentToday);
  return Math.max(MIN_GAP_MS, Math.floor((end - from.getTime()) / (remaining + 1)));
}
