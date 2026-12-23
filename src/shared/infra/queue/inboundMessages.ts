/**
 * Cópia no Postgres das mensagens recebidas. Se o Redis perder a fila, as que
 * não foram processadas são reenfileiradas.
 *
 * Só consulta o banco quando há algo pendente, para não manter o Neon acordado.
 * Nenhuma falha aqui pode impedir o processamento normal.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { prisma } from "@/libs/prismaClient";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("queue:inbound");

const SWEEP_MS = 60_000;
const MIN_AGE_MS = 2 * 60_000;
const MAX_AGE_MS = 30 * 60_000;
// O assistente do dono pergunta antes de agir, então pode esperar o dia todo.
const OWNER_MAX_AGE_MS = 24 * 60 * 60_000;
// Só com pendências antigas: consulta menos, para o Neon poder dormir.
const SLOW_SWEEP_MS = 15 * 60_000;
const KEEP_MS = 24 * 60 * 60_000;
const MAX_ATTEMPTS = 3;

export type InboundQueue = "owner-bot" | "whatsapp-ai";

export interface InboundTarget {
  getJob(jobId: string): Promise<{ getState(): Promise<string>; remove(): Promise<void> } | undefined>;
  add(data: unknown, jobId: string): Promise<unknown>;
}

// Começa ligado: depois de um reinício pode haver pendências no banco.
let mayHavePending = true;
let running = false;
let nextSweepAt = 0;
let timer: ReturnType<typeof setInterval> | null = null;

function key(): Buffer {
  const secret =
    process.env.OWNER_BOT_LINK_SECRET?.trim() || process.env.EVOLUTION_API_KEY?.trim() || "dev-secret";
  return createHash("sha256").update(secret).digest();
}

function seal(data: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

function open(payload: string): unknown {
  const raw = Buffer.from(payload, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
}

export async function saveInbound(queue: InboundQueue, jobId: string, data: unknown): Promise<void> {
  try {
    await prisma.$executeRaw`
      INSERT INTO "inbound_whatsapp_messages" ("jobId", "queue", "payload")
      VALUES (${jobId}, ${queue}, ${seal(data)})
      ON CONFLICT ("jobId") DO NOTHING`;
    mayHavePending = true;
    nextSweepAt = 0;
  } catch (err) {
    logger.warn({ err, jobId }, "Não foi possível guardar a mensagem recebida");
  }
}

export async function markInboundDone(jobId: string | undefined): Promise<void> {
  if (!jobId) return;
  try {
    await prisma.$executeRaw`
      UPDATE "inbound_whatsapp_messages"
      SET "doneAt" = (now() AT TIME ZONE 'utc'), "payload" = NULL
      WHERE "jobId" = ${jobId}`;
  } catch (err) {
    logger.warn({ err, jobId }, "Não foi possível marcar a mensagem como processada");
  }
}

export async function sweepInbound(targets: Record<InboundQueue, InboundTarget>): Promise<void> {
  if (!mayHavePending || running || Date.now() < nextSweepAt) return;
  running = true;
  // Desliga antes de ler: uma mensagem que chegue durante a varredura religa.
  mayHavePending = false;
  try {
    const now = Date.now();
    await prisma.$executeRaw`
      DELETE FROM "inbound_whatsapp_messages" WHERE "createdAt" < ${new Date(now - KEEP_MS)}`;
    const rows = await prisma.$queryRaw<
      { jobId: string; queue: InboundQueue; payload: string; createdAt: Date }[]
    >`
      SELECT "jobId", "queue", "payload", "createdAt" FROM "inbound_whatsapp_messages"
      WHERE "doneAt" IS NULL AND "attempts" < ${MAX_ATTEMPTS}
        AND "createdAt" > ${new Date(now - OWNER_MAX_AGE_MS)}
        AND ("queue" = 'owner-bot' OR "createdAt" > ${new Date(now - MAX_AGE_MS)})
      ORDER BY "createdAt" LIMIT 50`;
    if (rows.length > 0) mayHavePending = true;
    const onlyOld = rows.every((row) => now - row.createdAt.getTime() > MAX_AGE_MS);
    nextSweepAt = rows.length > 0 && onlyOld ? now + SLOW_SWEEP_MS : 0;

    for (const row of rows) {
      if (now - row.createdAt.getTime() < MIN_AGE_MS) continue;
      try {
        const target = targets[row.queue];
        const job = await target.getJob(row.jobId);
        if (job) {
          const state = await job.getState();
          if (state === "completed") await markInboundDone(row.jobId);
          if (state !== "failed") continue; // ainda na fila: não duplica
          await job.remove();
        }
        await target.add(open(row.payload), row.jobId);
        await prisma.$executeRaw`
          UPDATE "inbound_whatsapp_messages" SET "attempts" = "attempts" + 1
          WHERE "jobId" = ${row.jobId}`;
        logger.warn({ jobId: row.jobId }, "Mensagem sem resposta reenfileirada");
      } catch (err) {
        logger.warn({ err, jobId: row.jobId }, "Não foi possível reenfileirar a mensagem");
      }
    }
  } catch (err) {
    mayHavePending = true;
    logger.warn({ err }, "Falha ao procurar mensagens pendentes");
  } finally {
    running = false;
  }
}

export function startInboundSweeper(targets: Record<InboundQueue, InboundTarget>): void {
  if (process.env.VITEST || timer) return;
  timer = setInterval(() => void sweepInbound(targets), SWEEP_MS);
  timer.unref?.();
  logger.info("Recuperação de mensagens iniciada");
}
