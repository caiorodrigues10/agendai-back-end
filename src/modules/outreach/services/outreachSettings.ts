import { z } from "zod";
const db = async () => (await import("@/libs/prismaClient")).prisma;
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";

const image = z.string().startsWith("data:image/jpeg;base64,").max(1_400_000);
export const outreachSettingsSchema = z.object({
  firstMessage: z.string().trim().max(1_000),
  followUpMessage: z.string().trim().max(1_000),
  firstImage: image.nullable(),
  extraImages: z.array(image).max(5),
  overrideCampaigns: z.boolean().default(false),
  interestWords: z.string().trim().max(500).default(""),
});
export type OutreachSettings = z.infer<typeof outreachSettingsSchema>;

const EMPTY: OutreachSettings = { firstMessage: "", followUpMessage: "", firstImage: null, extraImages: [], overrideCampaigns: false, interestWords: "" };
const HEARTBEAT = "outreach:worker:heartbeat";

export async function getOutreachSettings(): Promise<OutreachSettings> {
  if (process.env.VITEST) return EMPTY;
  const row = await (await db()).outreachSetting.findUnique({ where: { id: "global" } });
  const data = row?.data as Partial<OutreachSettings> | undefined;
  return { ...EMPTY, ...data, overrideCampaigns: data?.overrideCampaigns ?? Boolean(data?.firstMessage) };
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

const PHOTO_FAILURES = "outreach:photo-failures";
const LAST_REPLY = "outreach:last-inbound";

export async function recordPhotoFailure(): Promise<void> {
  try {
    const redis = getRedisConnection();
    if ((await redis.incr(PHOTO_FAILURES)) === 1) await redis.expire(PHOTO_FAILURES, 86_400);
  } catch {
    // o aviso no painel é opcional
  }
}

export async function recordInbound(): Promise<void> {
  if (process.env.VITEST) return;
  await getRedisConnection().set(LAST_REPLY, new Date().toISOString()).catch(() => undefined);
}

export async function getOutreachSignals(): Promise<{ photoFailures: number; lastInboundAt: string | null }> {
  if (process.env.VITEST) return { photoFailures: 0, lastInboundAt: null };
  try {
    const [failures, last] = await getRedisConnection().mget(PHOTO_FAILURES, LAST_REPLY);
    return { photoFailures: Number(failures ?? 0), lastInboundAt: last ?? null };
  } catch {
    return { photoFailures: 0, lastInboundAt: null };
  }
}
