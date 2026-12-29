import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AppError } from "@/shared/errors/AppError";
import { defaultProfile, withSiteLink } from "./outreachProfiles";
import { hasOwnNumber, listOwnNumbers, NUMBER_PREFIX } from "./outreachNumbers";
const db = async () => (await import("@/libs/prismaClient")).prisma;
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";

const image = z.string().startsWith("data:image/jpeg;base64,").max(1_400_000);
export const outreachSettingsSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  firstMessage: z.string().trim().max(1_000),
  followUpMessage: z.string().trim().max(1_000),
  firstImage: image.nullable(),
  secondImage: image.nullable().default(null),
  extraImages: z.array(image).max(6),
  overrideCampaigns: z.boolean().default(false),
  interestWords: z.string().trim().max(500).default(""),
});
export type OutreachSettings = z.infer<typeof outreachSettingsSchema>;

const EMPTY: OutreachSettings = { firstMessage: "", followUpMessage: "", firstImage: null, secondImage: null, extraImages: [], overrideCampaigns: false, interestWords: "" };
/** Artes da 2ª resposta usadas enquanto nada foi salvo no painel. */
export async function loadDefaultExtraImages(): Promise<string[]> {
  const images = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((n) =>
      readFile(path.join(process.cwd(), "assets", "divulgacao", `interesse-${n}.jpg`), "base64")
        .then((base64) => `data:image/jpeg;base64,${base64}`)
        .catch(() => null)
    )
  );
  return images.filter((i): i is string => i !== null);
}

const HEARTBEAT = "outreach:worker:heartbeat";

export const categoryIdSchema = z.string().regex(/^(global|cat-[a-z0-9]{1,20})$/).default("global");

export async function listOutreachCategories() {
  const prisma = await db();
  const [own, active, rows, leads, campaigns] = await Promise.all([
    listOwnNumbers(),
    getActiveCategory(),
    // Extrair só o nome evita carregar todas as fotos em cada atualização.
    prisma.$queryRaw<{ id: string; name: string | null }[]>`
      SELECT id, data->>'name' AS name FROM outreach_settings WHERE id LIKE 'cat-%' ORDER BY id
    `,
    prisma.outreachLead.groupBy({ by: ["category"], where: { status: "NEW" }, _count: { _all: true } }),
    prisma.outreachCampaign.findMany({
      where: { status: { in: ["RUNNING", "PAUSED"] } },
      select: { category: true, status: true },
    }),
  ]);
  const names = new Map(rows.map((row) => [row.id, row.name ?? row.id]));
  const ids = new Set(["global", active, ...names.keys(), ...own, ...leads.map((l) => l.category), ...campaigns.map((c) => c.category)]);
  return Array.from(ids, (id) => ({
    id,
    name: id === "global" ? "Barbearia" : names.get(id) ?? id,
    active: id === active,
    ownNumber: own.includes(id),
    newCount: leads.find((l) => l.category === id)?._count._all ?? 0,
    running: campaigns.some((c) => c.category === id && c.status === "RUNNING"),
    paused: campaigns.some((c) => c.category === id && c.status === "PAUSED"),
  }));
}

export async function getOutreachSettings(id = "global"): Promise<OutreachSettings> {
  if (process.env.VITEST) return EMPTY;
  const row = await (await db()).outreachSetting.findUnique({ where: { id } });
  const data = row?.data as (Partial<OutreachSettings> & { extrasSet?: boolean }) | undefined;
  // Depois de salvar no painel, vale o que foi salvo, mesmo sem nenhuma foto.
  const extraImages = data?.extrasSet || data?.extraImages?.length ? (data.extraImages ?? []) : id === "global" ? await loadDefaultExtraImages() : [];
  const profile = defaultProfile(id);
  const merged = { ...EMPTY, ...data, extraImages, overrideCampaigns: data?.overrideCampaigns ?? Boolean(data?.firstMessage) };
  if (!profile) return merged;
  return { ...merged, firstMessage: withSiteLink(merged.firstMessage || profile.firstMessage), followUpMessage: merged.followUpMessage || profile.followUpMessage, overrideCampaigns: true };
}

export async function saveOutreachSettings(data: OutreachSettings, id = "global"): Promise<OutreachSettings> {
  await (await db()).outreachSetting.upsert({ where: { id }, create: { id, data: { ...data, extrasSet: true } }, update: { data: { ...data, extrasSet: true } } });
  return data;
}

export async function getActiveCategory(): Promise<string> {
  if (process.env.VITEST) return "global";
  const row = await (await db()).outreachSetting.findUnique({ where: { id: "active" } });
  return (row?.data as { id?: string } | undefined)?.id ?? "global";
}

export async function requireActiveCategory(expected?: string): Promise<string> {
  const active = await getActiveCategory();
  // Com número próprio a categoria não depende da categoria ativa do número principal.
  if (expected && (await hasOwnNumber(expected))) return expected;
  if (expected && active !== expected) {
    throw new AppError("Ative a categoria da campanha antes de iniciar o envio.", 409, undefined, "OUTREACH_CATEGORY_INACTIVE");
  }
  return active;
}

export async function activateCategory(id: string): Promise<void> {
  if (await hasOwnNumber(id)) throw new AppError("Esta categoria tem número próprio e já envia por ele", 409);
  if (id !== "global") {
    const s = await getOutreachSettings(id);
    if (s.firstMessage.length < 20 || !s.followUpMessage) {
      throw new AppError("Salve a primeira mensagem (mínimo de 20 caracteres) e a de interesse antes de rodar esta categoria", 409);
    }
  }
  await (await db()).outreachSetting.upsert({ where: { id: "active" }, create: { id: "active", data: { id } }, update: { data: { id } } });
}

export async function enableOwnNumber(category: string): Promise<void> {
  if (category === "global") throw new AppError("A Barbearia usa o número principal", 409);
  if ((await getActiveCategory()) === category) {
    throw new AppError("Esta categoria está ativa no número principal. Ative outra antes de dar um número próprio a ela.", 409);
  }
  const s = await getOutreachSettings(category);
  if (s.firstMessage.length < 20 || !s.followUpMessage) throw new AppError("Salve as mensagens desta categoria antes", 409);
  const id = `${NUMBER_PREFIX}${category}`;
  await (await db()).outreachSetting.upsert({ where: { id }, create: { id, data: {} }, update: {} });
}

export async function disableOwnNumber(category: string): Promise<void> {
  await (await db()).outreachSetting.deleteMany({ where: { id: `${NUMBER_PREFIX}${category}` } });
}

export async function assertNoRunningCampaign(category: string): Promise<void> {
  const running = await (await db()).outreachCampaign.count({ where: { category, status: "RUNNING" } });
  if (running) throw new AppError("Pause a campanha desta categoria antes de remover o número", 409);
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
