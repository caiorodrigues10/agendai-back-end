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

// Sem categoria é o horário geral. A chave precisa caber em 32 caracteres.
const scheduleId = (category?: string) => (category ? `sch:${category}` : "schedule");

/** Horário e dias salvos no painel para a categoria (ou o geral). */
export async function getSavedSchedule(category?: string): Promise<SendSchedule | null> {
  if (process.env.VITEST && !process.env.OUTREACH_TEST_SETTINGS) return null;
  const row = await (await db()).outreachSetting.findUnique({ where: { id: scheduleId(category) } });
  return (row?.data as unknown as SendSchedule | undefined) ?? null;
}

export async function saveSchedule(s: SendSchedule, category?: string): Promise<void> {
  const id = scheduleId(category);
  const data = { windowStartHour: s.windowStartHour, windowEndHour: s.windowEndHour, sendDays: s.sendDays };
  await (await db()).outreachSetting.upsert({ where: { id }, create: { id, data }, update: { data } });
}

/** A categoria volta a usar o horário geral. */
export async function removeSchedule(category: string): Promise<void> {
  await (await db()).outreachSetting.deleteMany({ where: { id: scheduleId(category) } });
}

export async function loadOutreachConfig(category?: string): Promise<OutreachConfig> {
  const cfg = getOutreachConfig();
  const limit = await getSavedNumberLimit();
  const own = category ? await getSavedSchedule(category) : null;
  const general = own ? null : await getSavedSchedule();
  return { ...cfg, ...(own ?? general), dailyLimit: limit ?? cfg.dailyLimit };
}
