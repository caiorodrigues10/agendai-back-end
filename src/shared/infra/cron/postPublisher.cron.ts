import cron from "node-cron";
import { prisma } from "@/libs/prismaClient";
import { env, isPostsEnabled } from "@/config/env";
import {
  persistPostImage,
  deletePostImage,
} from "@/modules/posts/services/postImageStorageService";
import { defaultDesignForSegment } from "@/modules/posts/templates/_design/catalog";
import { minimizeDesignData } from "@/modules/posts/templates/_design/contentPolicy";
import { ICON_PATHS } from "@/modules/posts/templates/_design/primitives/icons";
import { renderDesign } from "@/modules/posts/templates/_design/renderDesign";
import type { DesignData, DesignSegment } from "@/modules/posts/templates/_design/spec";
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

/** Converte "HH:MM" em minutos desde a meia-noite. */
function timeToMinutes(value: string): number {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

/** Máximo de serviços no `designContent` — mesmo teto do schema do motor. */
const AUTO_POST_MAX_SERVICES = 8;
/** Limite de caracteres do nome no `designContent` — mesmo teto do schema. */
const AUTO_POST_MAX_SERVICE_NAME = 80;
/** Teto de preço aceito pelo `designDataSchema`. */
const AUTO_POST_MAX_PRICE = 1_000_000;

type RegisteredService = {
  name: string;
  price: number | null;
  icon?: string | null;
};

/**
 * Serviços cadastrados → itens do `designContent`.
 *
 * Só entra o que está **cadastrado**: nome e preço reais, na ordem do
 * cadastro. Um serviço sem preço (0/null) aparece **sem preço** — nunca
 * "R$ 0" nem "sob consulta" inventado. O ícone só entra quando é um nome
 * Lucide conhecido pelo motor.
 *
 * Sem serviços válidos, devolve `undefined`: o bloco de serviços não
 * renderiza e não reserva espaço (regra de ouro do motor).
 */
function buildAutoPostServices(
  rows: RegisteredService[]
): DesignData["services"] {
  const items: NonNullable<DesignData["services"]> = [];
  for (const row of rows) {
    if (items.length >= AUTO_POST_MAX_SERVICES) break;
    const name = (row.name ?? "").trim();
    if (!name) continue;
    const price =
      typeof row.price === "number" &&
      Number.isFinite(row.price) &&
      row.price > 0 &&
      row.price <= AUTO_POST_MAX_PRICE
        ? row.price
        : undefined;
    const icon =
      typeof row.icon === "string" && row.icon in ICON_PATHS ? row.icon : undefined;
    items.push({
      name: name.slice(0, AUTO_POST_MAX_SERVICE_NAME),
      ...(price !== undefined ? { price } : {}),
      ...(icon ? { icon } : {}),
    });
  }
  return items.length ? items : undefined;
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

      // O cron pode rodar alguns minutos depois da abertura (default: 5 min).
      // A elegibilidade começa no horário de abertura e, em expediente normal,
      // termina no fechamento. Em expediente noturno o fechamento ocorre no
      // dia seguinte. `autoPostLastDate` mantém o limite de um auto-post/dia.
      const nowMinutes = timeToMinutes(now.time);
      const openMinutes = timeToMinutes(schedule?.openTime ?? "00:00");
      const closeMinutes = timeToMinutes(schedule?.closeTime ?? "00:00");
      const isOvernight = closeMinutes <= openMinutes;
      if (
        !schedule ||
        !schedule.isOpen ||
        nowMinutes < openMinutes ||
        (!isOvernight && nowMinutes > closeMinutes) ||
        lastAutoPostDay === now.dateKey
      ) {
        continue;
      }

      // Auto-post factual: o horário real de abertura + os serviços que
      // estão cadastrados. Nada é inventado — sem CTA ("Vem pra cá!",
      // "Entrar na fila"), sem promoção, sem combo, sem validade e sem
      // preço padrão. Salão fechado ou sem horário não gera post.
      const title = `Hoje abrimos às ${schedule.openTime}.`;
      const segment = shop.businessSegment as DesignSegment;
      const advertisingRestricted = isAdvertisingRestricted(shop.businessSegment);
      const design = defaultDesignForSegment(segment, { advertisingRestricted });
      if (!design) {
        throw new Error(`Nenhum design Design v3 disponível para o segmento ${shop.businessSegment}`);
      }
      // Serviços ativos do cadastro, na ordem do cadastro (nome ascendente,
      // a mesma ordem da listagem de serviços do salão).
      const registeredServices = await prisma.service.findMany({
        where: { barbershopId: shop.id, active: true },
        select: { name: true, price: true, icon: true },
        orderBy: { name: "asc" },
        take: AUTO_POST_MAX_SERVICES,
      });
      const services = buildAutoPostServices(registeredServices);
      // Em segmento restrito (`advertisingRestricted`), `minimizeDesignData`
      // remove o preço e mantém só o nome do serviço — antes de persistir
      // e antes de renderizar.
      const designContent = minimizeDesignData(
        {
          businessName: shop.name,
          headline: title,
          whatsapp: shop.whatsapp || null,
          logoUrl: shop.logoUrl || null,
          ...(services ? { services } : {}),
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
            // Sem CTA: o auto-post informa o horário de abertura, não convida
            // a comprar/entrar na fila.
            ctaText: null,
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
 * Agenda a publicação automática de posts (America/Sao_Paulo).
 * - Publica posts SCHEDULED com scheduledFor vencido;
 * - Gera auto-post no horário de abertura do salão (1x por dia);
 * - Lock Redis evita auto-post duplicado entre réplicas;
 * - Erros só são logados; nunca derrubam o processo.
 *
 * Com `POSTS_ENABLED=false` (default) o cron **não é agendado**: nenhum post
 * pode ser gerado sozinho. Loga UMA vez, avisando que o módulo está
 * desligado — sem tocar banco, renderizador ou storage.
 */
export function schedulePostPublisher(log: CronLogger): void {
  if (!isPostsEnabled()) {
    log.info(
      { flag: "POSTS_ENABLED" },
      "Módulo de Posts desligado — cron de publicação de posts não agendado"
    );
    return;
  }
  try {
    const schedule = env.cronSchedules.postPublisher;
    cron.schedule(
      schedule,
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
      { schedule, timezone: SAO_PAULO_TZ },
      "Cron de publicação de posts agendado"
    );
  } catch (err) {
    log.error?.({ err }, "Não foi possível agendar cron de publicação de posts");
  }
}