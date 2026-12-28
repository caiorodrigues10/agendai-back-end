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

export async function loadOutreachConfig(): Promise<OutreachConfig> {
  const cfg = getOutreachConfig();
  return { ...cfg, dailyLimit: (await getSavedNumberLimit()) ?? cfg.dailyLimit };
}
