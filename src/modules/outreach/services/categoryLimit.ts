/** Limite de mensagens por dia de cada categoria. Sem valor salvo, vale o padrão. */
const db = async () => (await import("@/libs/prismaClient")).prisma;
const id = (category: string) => `limit:${category}`;

export const DEFAULT_CATEGORY_LIMIT = 20;

/** null = nada salvo (usa o padrão). */
export async function getCategoryLimit(category: string): Promise<number | null> {
  if (process.env.VITEST) return null;
  const row = await (await db()).outreachSetting.findUnique({ where: { id: id(category) } });
  const value = (row?.data as { daily?: unknown } | undefined)?.daily;
  return typeof value === "number" ? value : null;
}

export async function saveCategoryLimit(category: string, daily: number | null): Promise<void> {
  const table = (await db()).outreachSetting;
  if (daily === null) {
    await table.deleteMany({ where: { id: id(category) } });
    return;
  }
  await table.upsert({ where: { id: id(category) }, create: { id: id(category), data: { daily } }, update: { data: { daily } } });
}
