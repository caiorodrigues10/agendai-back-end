import cron from "node-cron";
import { prisma } from "@/libs/prismaClient";
import {
  persistPostImage,
  deletePostImage,
} from "@/modules/posts/services/postImageStorageService";
import { defaultDesignForSegment } from "@/modules/posts/templates/_design/catalog";
import { minimizeDesignData } from "@/modules/posts/templates/_design/contentPolicy";
import { renderDesign } from "@/modules/posts/templates/_design/renderDesign";
import type { DesignSegment } from "@/modules/posts/templates/_design/spec";
import { isAdvertisingRestricted } from "@/shared/segments/advertising";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { withCronLock, spMinuteKey, type CronLockContext } from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";

type CronLogger = {
  info: (obj: object | string, msg?: string) => void;
  error: (obj: object | string, msg?: string) => void;
  warn?: (obj: object | string, msg?: string) => void;
};

const SAO_PAULO_TZ = "America/Sao_Paulo";

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Data/hora atuais no fuso America/Sao_Paulo (dia da semana, HH:MM e YYYY-MM-DD). */
function nowInSaoPaulo() {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: SAO_PAULO_TZ,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(new Date())) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return {
    dayOfWeek: WEEKDAY_INDEX[parts.weekday],
    time: `${parts.hour}:${parts.minute}`,
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

/** Formata uma data como YYYY-MM-DD no fuso America/Sao_Paulo. */
function dateKeyInSaoPaulo(date: Date): string {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: SAO_PAULO_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Publica posts agendados vencidos e gera auto-posts no horário de abertura. */
async function runPostPublisherTick(log: CronLogger, ctx: CronLockContext) {
  const scheduledPosts = await prisma.feedPost.findMany({
    where: { status: "SCHEDULED", scheduledFor: { lte: new Date() } },
    select: { id: true, barbershopId: true, title: true, ctaText: true },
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

  const now = nowInSaoPaulo();
  const shops = await prisma.barbershop.findMany({
    where: { autoPostEnabled: true },
    select: {
      id: true,
      name: true,
      logoUrl: true,
      whatsapp: true,
      businessSegment: true,
      autoPostLastDate: true,
    },
  });

  for (let i = 0; i < shops.length; i++) {
    if (!ctx.isLockHeld()) {
      log.warn?.(
        { remaining: shops.length - i },
        "Lock de cron perdido — auto-post de abertura interrompido"
      );
      return;
    }
    const shop = shops[i];
    try {
      const schedule = await prisma.schedule.findFirst({
        where: { barbershopId: shop.id, dayOfWeek: now.dayOfWeek },
        select: { isOpen: true, openTime: true, closeTime: true },
      });

      const lastAutoPostDay = shop.autoPostLastDate
        ? dateKeyInSaoPaulo(shop.autoPostLastDate)
        : null;

      if (
        !schedule ||
        !schedule.isOpen ||
        schedule.openTime !== now.time ||
        lastAutoPostDay === now.dateKey
      ) {
        continue;
      }

      const services = await prisma.service.findMany({
        where: { barbershopId: shop.id, active: true },
        select: { name: true, price: true },
        orderBy: { createdAt: "desc" },
        take: 3,
      });

      const title = `Abrimos às ${schedule.openTime}! Vem pra cá!`;
      const ctaText = "Entrar na fila";
      const segment = shop.businessSegment as DesignSegment;
      const advertisingRestricted = isAdvertisingRestricted(shop.businessSegment);
      const design = defaultDesignForSegment(segment, { advertisingRestricted });
      if (!design) {
        throw new Error(`Nenhum design Design v3 disponível para o segmento ${shop.businessSegment}`);
      }
      const designContent = minimizeDesignData(
        {
          businessName: shop.name,
          headline: title,
          cta: ctaText,
          whatsapp: shop.whatsapp || null,
          logoUrl: shop.logoUrl || null,
          services: services.map((service) => ({
            name: service.name,
            price: service.price,
          })),
        },
        advertisingRestricted,
      );
      const { result } = await renderDesign({
        designKey: design.key,
        designVersion: design.version,
        segment,
        data: designContent,
        format: "portrait",
        advertisingRestricted,
      });
      const art = await persistPostImage(
        shop.id,
        `data:${result.mimeType};base64,${result.buffer.toString("base64")}`,
      );

      let createdPost;
      try {
        createdPost = await prisma.feedPost.create({
          data: {
            barbershopId: shop.id,
            authorId: null,
            type: "ANNOUNCEMENT",
            title,
            content: "",
            imageUrl: art.imageUrl,
            imageAssetName: art.imageAssetName,
            status: "PUBLISHED",
            postMode: "BOTH",
            ctaText,
            templateKey: "agenda-aberta",
            format: "PORTRAIT",
            paletteKey: "brand",
            designKey: design.key,
            designVersion: design.version,
            designContent,
            publishedAt: new Date(),
          },
        });
      } catch (err) {
        // Compensação: arte subiu mas o post não foi gravado — remove o asset
        // órfão e deixa o catch externo logar (nunca regrava base64 aqui).
        if (art.imageAssetName) await deletePostImage(art.imageAssetName);
        throw err;
      }

      void createdPost; // WhatsApp não é disparado: envio é ação explícita.

      await prisma.barbershop.update({
        where: { id: shop.id },
        data: { autoPostLastDate: new Date() },
      });

      log.info(
        { barbershopId: shop.id, openTime: schedule.openTime },
        "Auto-post de abertura publicado"
      );
    } catch (err) {
      log.error(
        { err, barbershopId: shop.id },
        "Falha ao gerar auto-post de abertura"
      );
    }
  }
}

/**
 * Agenda a publicação automática de posts a cada minuto (America/Sao_Paulo).
 * - Publica posts SCHEDULED com scheduledFor vencido;
 * - Gera auto-post no horário de abertura do salão (1x por dia);
 * - Lock Redis evita auto-post duplicado entre réplicas;
 * - Erros só são logados; nunca derrubam o processo.
 */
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