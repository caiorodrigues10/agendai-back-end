import { z } from "zod";
const db = async () => (await import("@/libs/prismaClient")).prisma;
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";

const image = z.string().startsWith("data:image/jpeg;base64,").max(1_400_000);
export const outreachSettingsSchema = z.object({
  firstMessage: z.string().trim().max(1_000),
  followUpMessage: z.string().trim().max(1_000),
  firstImage: image.nullable(),
  extraImages: z.array(image).max(5),
});
export type OutreachSettings = z.infer<typeof outreachSettingsSchema>;

const EMPTY: OutreachSettings = { firstMessage: "", followUpMessage: "", firstImage: null, extraImages: [] };
const HEARTBEAT = "outreach:worker:heartbeat";

export async function getOutreachSettings(): Promise<OutreachSettings> {
  if (process.env.VITEST) return EMPTY;
  const row = await (await db()).outreachSetting.findUnique({ where: { id: "global" } });
  return { ...EMPTY, ...(row?.data as Partial<OutreachSettings> | undefined) };
}

export async function saveOutreachSettings(data: OutreachSettings): Promise<OutreachSettings> {
  await (await db()).outreachSetting.upsert({ where: { id: "global" }, create: { id: "global", data }, update: { data } });
  return data;
}

/** Sinal de vida do processo que dispara as mensagens. */
export async function beatOutreachWorker(): Promise<void> {
  await getRedisConnection().set(HEARTBEAT, "1", "EX", 90).catch(() => undefined);
}

export async function isOutreachWorkerAlive(): Promise<boolean> {
  if (process.env.VITEST) return true;
  return getRedisConnection().get(HEARTBEAT).then(Boolean).catch(() => false);
}
