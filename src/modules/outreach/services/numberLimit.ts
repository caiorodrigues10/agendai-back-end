/** Limite diário de cada número, definido no painel. Sem nada salvo, vale o padrão do ambiente. */
import { getOutreachConfig, type OutreachConfig } from "./outreachConfig";

const db = async () => (await import("@/libs/prismaClient")).prisma;
const ID = "number-limit";

export async function getSavedNumberLimit(): Promise<number | null> {
  if (process.env.VITEST) return null;
  const row = await (await db()).outreachSetting.findUnique({ where: { id: ID } });
  const value = (row?.data as { daily?: unknown } | undefined)?.daily;
  return typeof value === "number" ? value : null;
}

export async function saveNumberLimit(daily: number): Promise<void> {
  await (await db()).outreachSetting.upsert({ where: { id: ID }, create: { id: ID, data: { daily } }, update: { data: { daily } } });
}

export interface SendSchedule {
  windowStartHour: number;
  windowEndHour: number;
  sendDays: number[];
}

/** Horário e dias de envio definidos no painel. */
export async function getSavedSchedule(): Promise<SendSchedule | null> {
  if (process.env.VITEST) return null;
  const row = await (await db()).outreachSetting.findUnique({ where: { id: "schedule" } });
  return (row?.data as unknown as SendSchedule | undefined) ?? null;
}

export async function saveSchedule(s: SendSchedule): Promise<void> {
  const data = { windowStartHour: s.windowStartHour, windowEndHour: s.windowEndHour, sendDays: s.sendDays };
  await (await db()).outreachSetting.upsert({ where: { id: "schedule" }, create: { id: "schedule", data }, update: { data } });
}

export async function loadOutreachConfig(): Promise<OutreachConfig> {
  const cfg = getOutreachConfig();
  const [limit, schedule] = await Promise.all([getSavedNumberLimit(), getSavedSchedule()]);
  return { ...cfg, ...schedule, dailyLimit: limit ?? cfg.dailyLimit };
}
