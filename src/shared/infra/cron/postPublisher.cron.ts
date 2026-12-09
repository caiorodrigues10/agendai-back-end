import cron from "node-cron";
import { prisma } from "@/libs/prismaClient";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { withCronLock, spMinuteKey, type CronLockContext } from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";

type CronLogger = {
  info: (obj: object | string, msg?: string) => void;
  error: (obj: object | string, msg?: string) => void;
  warn?: (obj: object | string, msg?: string) => void;
};

const SAO_PAULO_TZ = "America/Sao_Paulo";

async function runPostPublisherTick(log: CronLogger, ctx: CronLockContext) {
  const scheduledPosts = await prisma.feedPost.findMany({
    where: { status: "SCHEDULED", scheduledFor: { lte: new Date() } },
    select: { id: true },
  });

  let publishedCount = 0;

  for (let i = 0; i < scheduledPosts.length; i++) {
    if (!ctx.isLockHeld()) {
      log.warn?.(
        { remaining: scheduledPosts.length - i },
        "Lock de cron perdido — publicação de posts interrompida"
      );
      break;
    }
    const post = scheduledPosts[i];
    try {
      // Atômico: só publica se ainda estiver SCHEDULED (evita corrida com
      // publicação manual ou cancelamento de agendamento).
      const result = await prisma.feedPost.updateMany({
        where: { id: post.id, status: "SCHEDULED" },
        data: { status: "PUBLISHED", publishedAt: new Date(), scheduledFor: null },
      });
      if (result.count === 0) continue;
      publishedCount++;

      // WhatsApp NÃO é disparado aqui: envio é ação explícita do usuário.
    } catch (err) {
      log.error({ err, postId: post.id }, "Falha ao publicar post agendado");
    }
  }

  if (publishedCount > 0) {
    log.info({ count: publishedCount }, "Posts agendados publicados pelo cron");
  }
}

/** Publica apenas posts que a equipe agendou explicitamente. */
export function schedulePostPublisher(log: CronLogger): void {
  try {
    cron.schedule(
      "*/1 * * * *",
      withCronCorrelation("post-publisher", async () => {
        try {
          const scheduledKey = spMinuteKey();
          await withCronLock(
            getRedisConnection(),
            { jobName: "post-publisher", scheduledKey },
            async (ctx) => {
              await runPostPublisherTick(log, ctx);
            }
          );
        } catch (err) {
          log.error({ err }, "Falha ao rodar cron de publicação de posts");
        }
      }),
      { timezone: SAO_PAULO_TZ }
    );
    log.info(
      { schedule: "*/1 * * * *", timezone: SAO_PAULO_TZ },
      "Cron de publicação de posts agendado"
    );
  } catch (err) {
    log.error?.({ err }, "Não foi possível agendar cron de publicação de posts");
  }
}