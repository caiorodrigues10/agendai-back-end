import { FastifyRequest, FastifyReply } from "fastify";
import { postAudience } from '../services/postAudience';
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { FEED_TYPE_MAP } from "@/modules/feed/schemas/feedSchemas";
import {
  POST_MODE_MAP,
  createPostSchema,
  updatePostSchema,
  previewPostQuerySchema,
  listScheduledQuerySchema,
  listPostsQuerySchema,
  schedulePostSchema,
  getConfigQuerySchema,
  saveConfigBodySchema,
  postParamsSchema,
  generatePostSchema,
} from "../schemas/postsSchemas";
import {
  buildPostSvg,
  pngToDataUrl,
  renderPostSvgToPng,
} from "../services/postImageService";
import {
  generatePostContent,
  DailyLimitExceededError,
} from "../services/postAiService";
import { broadcastPostToClients } from "../services/postBroadcastService";
import { getModuleLogger } from "@/shared/utils/logger";
import { whatsAppNotConnectedError } from "@/modules/barbershops/utils/shopEvolutionInstance";
import { listPostTemplates } from "../services/postTemplates";
import { loadPostStockImage } from "../services/postStockImages";
import { assertOwnedPostVideo } from "../services/postVideoOwnership";
import { listPostPalettes } from "../services/postPalettes";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";

const logger = getModuleLogger("posts:controller");

const ENUM_TO_INPUT = {
  HAIRCUT: "haircut",
  BEARD: "beard",
  ANNOUNCEMENT: "announcement",
} as const;

const postSelect = {
  id: true,
  barbershopId: true,
  type: true,
  title: true,
  content: true,
  imageUrl: true,
  videoUrl: true,
  likes: true,
  _count: { select: { comments: true } },
  createdAt: true,
  status: true,
  scheduledFor: true,
  publishedAt: true,
  postMode: true,
  ctaText: true,
  templateKey: true,
  format: true,
  paletteKey: true,
  designOptions: true,
  primaryMediaId: true,
  secondaryMediaId: true,
  author: { select: { name: true } },
} as const;

type PostRow = {
  id: string;
  barbershopId: string;
  type: keyof typeof ENUM_TO_INPUT;
  title: string | null;
  content: string;
  imageUrl: string | null;
  videoUrl?: string | null;
  likes: number;
  _count: { comments: number };
  createdAt: Date;
  status: "DRAFT" | "SCHEDULED" | "PUBLISHED";
  scheduledFor: Date | null;
  publishedAt: Date | null;
  postMode: "QUEUE" | "APPOINTMENTS" | "BOTH";
  ctaText: string | null;
  templateKey: string;
  format: "SQUARE" | "PORTRAIT" | "STORY";
  paletteKey: string;
  designOptions: unknown;
  primaryMediaId: string | null;
  secondaryMediaId: string | null;
  author: { name: string } | null;
};

/** Converte a linha do banco para o formato consumido pelo front. */
function toPostResponse(post: PostRow) {
  return {
    id: post.id,
    barbershopId: post.barbershopId,
    type: ENUM_TO_INPUT[post.type],
    title: post.title ?? undefined,
    content: post.content,
    imageUrl: post.imageUrl ?? undefined,
    videoUrl: post.videoUrl ?? undefined,
    likes: post.likes,
    commentsCount: post._count.comments,
    createdAt: post.createdAt.getTime(),
    authorName: post.author?.name ?? "Equipe",
    status: post.status.toLowerCase(),
    scheduledFor: post.scheduledFor ? post.scheduledFor.getTime() : undefined,
    publishedAt: post.publishedAt ? post.publishedAt.getTime() : undefined,
    postMode: post.postMode.toLowerCase(),
    ctaText: post.ctaText ?? undefined,
    templateKey: post.templateKey ?? "agenda-aberta",
    format: (post.format ?? "SQUARE").toLowerCase(),
    paletteKey: post.paletteKey ?? "brand",
    designOptions: post.designOptions,
    primaryMediaId: post.primaryMediaId ?? undefined,
    secondaryMediaId: post.secondaryMediaId ?? undefined,
  };
}

/** Garante que o staff autenticado pode operar posts desta barbearia. */
function assertSameBarbershop(
  user: { role: string; barbershopId?: string },
  barbershopId: string
) {
  if (user.role === "MASTER_ADMIN") return;
  if (user.barbershopId !== barbershopId) {
    throw new AppError("Acesso negado: post não pertence ao seu salão", 403);
  }
}

function defaultCtaText(postMode: "queue" | "appointments" | "both"): string {
  if (postMode === "queue") return "Entrar na fila";
  if (postMode === "appointments") return "Agendar horário";
  return "Fila ou agenda";
}

async function assertShopWhatsAppConnected(barbershopId: string): Promise<void> {
  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { evolutionInstanceName: true },
  });
  if (!shop?.evolutionInstanceName?.trim()) throw whatsAppNotConnectedError();
}

/** Carrega o contexto visual do post: salão, serviços top 3 e horário de hoje. */
async function loadPostContext(barbershopId: string) {
  const barbershop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { id: true, name: true, logoUrl: true, businessSegment: true, targetAudience: true },
  });
  if (!barbershop) throw new AppError("Barbearia não encontrada", 404);

  const [services, schedule] = await Promise.all([
    prisma.service.findMany({
      where: { barbershopId, active: true },
      select: { name: true, price: true },
      orderBy: { createdAt: "desc" },
      take: 3,
    }),
    prisma.schedule.findFirst({
      where: { barbershopId, dayOfWeek: new Date().getDay() },
      select: { isOpen: true, openTime: true, closeTime: true },
    }),
  ]);

  return { barbershop, services, schedule };
}

async function loadMediaDataUrl(
  mediaId: string | null | undefined,
  barbershopId: string
): Promise<string | null> {
  if (!mediaId) return null;
  const media = await prisma.postMedia.findFirst({
    where: { id: mediaId, barbershopId },
    select: { url: true },
  });
  if (!media?.url) throw new AppError("Imagem não encontrada na biblioteca deste salão", 404);
  try {
    const response = await fetch(media.url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new AppError("A foto enviada está indisponível. Envie novamente antes de publicar.", 503);
    const contentType = response.headers.get("content-type") || "image/jpeg";
    return `data:${contentType};base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("Não foi possível carregar a foto. Tente novamente antes de publicar.", 503);
  }
}

async function loadExternalImageUrl(url: string): Promise<string | null> {
  try {
    // O logo é opcional: um servidor de imagens lento não pode bloquear
    // prévias, rascunhos e publicações indefinidamente.
    const response = await fetch(url, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return null;
    const contentType = response.headers.get("content-type") || "image/png";
    return `data:${contentType};base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
}

function assertPublishable(post: {
  title?: string | null;
  content: string;
  imageUrl?: string | null;
  videoUrl?: string | null;
  templateKey?: string;
  primaryMediaId?: string | null;
  secondaryMediaId?: string | null;
}) {
  if (post.templateKey && post.templateKey !== "manual") {
    const required = listPostTemplates().find(template => template.key === post.templateKey)?.requiredMedia ?? 0;
    if ((required > 0 && !post.primaryMediaId) || (required > 1 && !post.secondaryMediaId)) {
      throw new AppError("A arte antiga exige fotos próprias. Escolha uma foto ou remova a arte antes de publicar.", 400);
    }
  }
  if (!post.title?.trim() && !post.content.trim() && !post.imageUrl && !post.videoUrl) {
    throw new AppError("Adicione um título, uma legenda, uma foto ou um vídeo antes de publicar.", 400);
  }
}

/** Gera a imagem (SVG → PNG → data-URL) com os defaults de título e CTA. */
async function buildPostImage(
  barbershopId: string,
  opts: {
    title?: string | null;
    ctaText?: string | null;
    postMode: "queue" | "appointments" | "both";
    templateKey?: string;
    format?: "square" | "portrait" | "story";
    paletteKey?: string;
    designOptions?: { focalX?: number; focalY?: number; overlay?: number };
    primaryMediaId?: string | null;
    secondaryMediaId?: string | null;
  }
) {
  const { barbershop, services, schedule } = await loadPostContext(barbershopId);
  const definition = listPostTemplates().find(item => item.key === (opts.templateKey ?? 'agenda-aberta'));
  const title = opts.title ?? definition?.sampleTitle ?? "Conheça nossos serviços";
  const ctaText = opts.ctaText ?? defaultCtaText(opts.postMode);
  const [primaryImageUrl, secondaryImageUrl, logoDataUrl] = await Promise.all([
    loadMediaDataUrl(opts.primaryMediaId, barbershopId),
    loadMediaDataUrl(opts.secondaryMediaId, barbershopId),
    // Fetch shop logo URL and convert to data URL for the renderer
    barbershop.logoUrl ? loadExternalImageUrl(barbershop.logoUrl) : Promise.resolve(null),
  ]);
  const template = listPostTemplates().find(item => item.key === (opts.templateKey ?? "agenda-aberta")) as { stockImageKey?: string } | undefined;
  const profile = postAudience(barbershop);
  const promotionPhotos: Record<string, Record<string, string>> = {
    "oferta-clean": {
      barber: "promo-photo-barber-tools",
      salon: "promo-photo-salon-lobby",
      beauty: "promo-photo-beauty-products",
    },
    "promocao-cobre": {
      barber: "promo-photo-barber-copper",
      salon: "promo-photo-salon-calendar",
      beauty: "promo-photo-beauty-gift",
    },
  };
  const promotionStock = opts.templateKey && profile.stock
    ? promotionPhotos[opts.templateKey]?.[profile.stock]
    : undefined;
  const stockKey = definition?.businessCategory
    ? definition.stockImageKey
    : promotionStock ?? (profile.stock && template?.stockImageKey ? profile.stock : undefined);
  const stockImageUrl = primaryImageUrl ? null : loadPostStockImage(stockKey);
  const illustrativeBackground = Boolean(stockImageUrl && template?.stockImageKey?.startsWith("promo-"));
  const svg = buildPostSvg({
    shopName: barbershop.name,
    logoUrl: logoDataUrl,
    services,
    todaySchedule: schedule,
    postMode: opts.postMode,
    ctaText,
    title,
    templateKey: opts.templateKey,
    format: opts.format,
    paletteKey: opts.paletteKey,
    designOptions: opts.designOptions,
    primaryImageUrl: primaryImageUrl ?? stockImageUrl,
    secondaryImageUrl,
    illustrativeBackground,
  });
  return pngToDataUrl(await renderPostSvgToPng(svg));
}

export class PostsController {
  async templatePreview(request: FastifyRequest, reply: FastifyReply) {
    const { key } = request.params as { key: string };
    if (!listPostTemplates().some(template => template.key === key)) throw new AppError("Modelo não encontrado", 404);
    const query = previewPostQuerySchema.parse({ ...(request.query as object), templateKey: key });
    assertSameBarbershop(request.user!, query.barbershopId);
    return reply.send({ success: true, data: { imageUrl: await buildPostImage(query.barbershopId, query) } });
  }
  async templates(request: FastifyRequest, reply: FastifyReply) {
    const query = request.query as { barbershopId?: string } | undefined;
    if (!query?.barbershopId) return reply.status(200).send({ success: true, data: listPostTemplates() });
    const { barbershopId } = getConfigQuerySchema.parse(query);
    assertSameBarbershop(request.user!, barbershopId);
    const shop = await prisma.barbershop.findUnique({ where: { id: barbershopId }, select: { businessSegment: true, targetAudience: true } });
    if (!shop) throw new AppError('Estabelecimento não encontrado', 404);
    const profile = postAudience(shop);
    return reply.status(200).send({ success: true, data: listPostTemplates().map(template => ({ ...template, recommended: template.businessCategory === profile.category, contextLabel: `${profile.label} · Público: ${profile.audience}` })) });
  }

  async palettes(_request: FastifyRequest, reply: FastifyReply) {
    return reply.status(200).send({ success: true, data: listPostPalettes() });
  }

  /** Pré-visualiza a imagem do post sem persistir nada. */
  async preview(request: FastifyRequest, reply: FastifyReply) {
    const query = previewPostQuerySchema.parse(request.query);
    assertSameBarbershop(request.user!, query.barbershopId);
    const imageUrl = await buildPostImage(query.barbershopId, {
      postMode: query.postMode,
      title: query.title,
      ctaText: query.ctaText,
      templateKey: query.templateKey,
      format: query.format,
      paletteKey: query.paletteKey,
      primaryMediaId: query.primaryMediaId,
      secondaryMediaId: query.secondaryMediaId,
      designOptions: query.designOptions,
    });
    return reply.status(200).send({ success: true, data: { imageUrl } });
  }

  /** Gera sugestões de título/CTA via IA (ou templates locais como fallback). */
  async generate(request: FastifyRequest, reply: FastifyReply) {
    const body = generatePostSchema.parse(request.body);
    const user = request.user!;

    assertSameBarbershop(user, body.barbershopId);

    try {
      const shop = await prisma.barbershop.findUnique({ where: { id: body.barbershopId }, select: { businessSegment: true, targetAudience: true } });
      if (!shop) throw new AppError('Estabelecimento não encontrado', 404);
      const result = await generatePostContent({ ...body, ...shop });
      return reply.status(200).send({ success: true, data: result });
    } catch (err) {
      if (err instanceof DailyLimitExceededError) {
        return reply.status(429).send({
          success: false,
          code: err.code,
          message: err.message,
          retryAfter: err.retryAfter.toISOString(),
        });
      }
      throw err;
    }
  }

  /**
   * Cria um post. Por padrão nasce como DRAFT — publicação e agendamento
   * têm rotas de ação explícitas. Nunca dispara WhatsApp aqui.
   */
  async create(request: FastifyRequest, reply: FastifyReply) {
    const user = request.user!;
    const body = createPostSchema.parse(request.body);

    assertSameBarbershop(user, body.barbershopId);

    assertOwnedPostVideo(body.videoUrl, body.barbershopId);

    const parsedScheduledFor = body.scheduledFor
      ? new Date(body.scheduledFor)
      : null;
    if (parsedScheduledFor && parsedScheduledFor.getTime() <= Date.now()) {
      throw new AppError("O agendamento precisa estar no futuro", 400);
    }

    const status =
      parsedScheduledFor !== null
        ? ("SCHEDULED" as const)
        : ("DRAFT" as const);

    const imageUrl = await loadMediaDataUrl(body.primaryMediaId, body.barbershopId);
    if (parsedScheduledFor) assertPublishable({ ...body, imageUrl });

    const post = await prisma.feedPost.create({
      data: {
        barbershopId: body.barbershopId,
        authorId: user.id,
        type: FEED_TYPE_MAP[body.type],
        title: body.title ?? null,
        content: body.content,
        imageUrl,
        videoUrl: body.videoUrl ?? null,
        status,
        postMode: POST_MODE_MAP[body.postMode],
        ctaText: body.ctaText ?? defaultCtaText(body.postMode),
        templateKey: "manual",
        format: (body.format ?? "square").toUpperCase() as "SQUARE" | "PORTRAIT" | "STORY",
        primaryMediaId: body.primaryMediaId ?? null,
        scheduledFor: parsedScheduledFor,
        publishedAt: null,
      },
      select: postSelect,
    });

    return reply.status(201).send({ success: true, data: toPostResponse(post) });
  }

  /** A foto escolhida substitui a imagem salva apenas quando o campo é enviado. */
  async update(request: FastifyRequest, reply: FastifyReply) {
    const { id } = postParamsSchema.parse(request.params);
    const body = updatePostSchema.parse(request.body);
    const user = request.user!;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: {
        id: true,
        barbershopId: true,
        status: true,
        title: true,
        content: true,
        imageUrl: true,
        videoUrl: true,
      },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);

    assertSameBarbershop(user, existing.barbershopId);

    assertOwnedPostVideo(body.videoUrl, existing.barbershopId);

    const imageUrl = body.primaryMediaId === undefined
      ? undefined
      : await loadMediaDataUrl(body.primaryMediaId, existing.barbershopId);
    if (existing.status !== "DRAFT") {
      assertPublishable({
        title: body.title === undefined ? existing.title : body.title,
        content: body.content ?? existing.content,
        imageUrl: imageUrl === undefined ? existing.imageUrl : imageUrl,
        videoUrl: body.videoUrl === undefined ? existing.videoUrl : body.videoUrl,
      });
    }

    const post = await prisma.feedPost.update({
      where: { id },
      data: {
        ...(body.title !== undefined && { title: body.title }),
        ...(body.ctaText !== undefined && { ctaText: body.ctaText }),
        ...(body.content !== undefined && { content: body.content }),
        ...(body.videoUrl !== undefined && { videoUrl: body.videoUrl }),
        ...(body.postMode && { postMode: POST_MODE_MAP[body.postMode] }),
        ...(body.format && { format: body.format.toUpperCase() as "SQUARE" | "PORTRAIT" | "STORY" }),
        ...(imageUrl !== undefined && {
          imageUrl, primaryMediaId: body.primaryMediaId, secondaryMediaId: null, templateKey: "manual",
        }),
      },
      select: postSelect,
    });

    return reply.status(200).send({ success: true, data: toPostResponse(post) });
  }

  /**
   * Publica um rascunho/agendado no perfil. Atômico: a guarda de status no
   * UPDATE impede publicação dupla mesmo com requisições concorrentes.
   * Não exige WhatsApp e não envia mensagens.
   */
  async publish(request: FastifyRequest, reply: FastifyReply) {
    const { id } = postParamsSchema.parse(request.params);
    const user = request.user!;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, status: true, title: true, content: true, imageUrl: true, videoUrl: true, templateKey: true, primaryMediaId: true, secondaryMediaId: true },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);
    assertSameBarbershop(user, existing.barbershopId);

    assertPublishable(existing);

    const result = await prisma.feedPost.updateMany({
      where: { id, status: { in: ["DRAFT", "SCHEDULED"] } },
      data: { status: "PUBLISHED", publishedAt: new Date(), scheduledFor: null },
    });
    if (result.count === 0) {
      throw new AppError("Este post já está publicado", 409);
    }

    const post = await prisma.feedPost.findUnique({ where: { id }, select: postSelect });
    if (!post) throw new AppError("Post não encontrado", 404);
    return reply.status(200).send({ success: true, data: toPostResponse(post) });
  }

  /** Agenda (ou reagenda) um post. Requer horário futuro (persistido em UTC). */
  async schedule(request: FastifyRequest, reply: FastifyReply) {
    const { id } = postParamsSchema.parse(request.params);
    const body = schedulePostSchema.parse(request.body);
    const user = request.user!;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, status: true, title: true, content: true, imageUrl: true, videoUrl: true, templateKey: true, primaryMediaId: true, secondaryMediaId: true },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);
    assertSameBarbershop(user, existing.barbershopId);

    if (existing.status === "PUBLISHED") {
      throw new AppError("Posts publicados não podem ser agendados. Reutilize o post para criar uma nova publicação.", 409);
    }

    assertPublishable(existing);

    const when = new Date(body.scheduledFor);
    if (when.getTime() <= Date.now()) {
      throw new AppError("O agendamento precisa estar no futuro", 400);
    }

    const result = await prisma.feedPost.updateMany({
      where: { id, barbershopId: existing.barbershopId, status: existing.status },
      data: { status: "SCHEDULED", scheduledFor: when, publishedAt: null },
    });
    if (result.count === 0) {
      throw new AppError("O status do post mudou. Atualize a lista antes de agendar.", 409);
    }

    const post = await prisma.feedPost.findUnique({ where: { id }, select: postSelect });
    if (!post) throw new AppError("Post não encontrado", 404);
    return reply.status(200).send({ success: true, data: toPostResponse(post) });
  }

  /** Cancela o agendamento: o post volta a ser rascunho. */
  async cancelSchedule(request: FastifyRequest, reply: FastifyReply) {
    const { id } = postParamsSchema.parse(request.params);
    const user = request.user!;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, status: true },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);
    assertSameBarbershop(user, existing.barbershopId);

    if (existing.status !== "SCHEDULED") {
      throw new AppError("Este post não está agendado", 400);
    }

    const result = await prisma.feedPost.updateMany({
      where: { id, barbershopId: existing.barbershopId, status: "SCHEDULED" },
      data: { status: "DRAFT", scheduledFor: null },
    });
    if (result.count === 0) {
      throw new AppError("O status do post mudou. Atualize a lista antes de cancelar o agendamento.", 409);
    }

    const post = await prisma.feedPost.findUnique({ where: { id }, select: postSelect });
    if (!post) throw new AppError("Post não encontrado", 404);
    return reply.status(200).send({ success: true, data: toPostResponse(post) });
  }

  /**
   * "Enviar pelo WhatsApp" — ação separada da publicação.
   * Lock no Redis impede envio duplicado ( retries / double-click ).
   */
  async sendWhatsapp(request: FastifyRequest, reply: FastifyReply) {
    const { id } = postParamsSchema.parse(request.params);
    const user = request.user!;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: {
        id: true,
        barbershopId: true,
        status: true,
        title: true,
        ctaText: true,
        imageUrl: true,
      },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);
    assertSameBarbershop(user, existing.barbershopId);

    if (existing.status !== "PUBLISHED") {
      throw new AppError("Publique o post no perfil antes de enviar pelo WhatsApp", 400);
    }

    await assertShopWhatsAppConnected(existing.barbershopId);

    const redis = getRedisConnection();
    const lockKey = `posts:whatsapp:lock:${existing.id}`;
    const acquired = await redis.set(lockKey, "1", "EX", 3600, "NX");
    if (!acquired) {
      throw new AppError(
        "Este post já foi enviado pelo WhatsApp recentemente",
        409
      );
    }

    try {
      const queued = await broadcastPostToClients(
        existing.barbershopId,
        existing.id,
        existing.title ?? "",
        existing.ctaText ?? null
      );

      return reply.status(200).send({ success: true, data: { queued } });
    } catch (err) {
      await redis.del(lockKey);
      throw err;
    }
  }

  /** Contagem de clientes elegíveis para o envio (prévia da confirmação). */
  async whatsappAudience(request: FastifyRequest, reply: FastifyReply) {
    const { id } = postParamsSchema.parse(request.params);
    const user = request.user!;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, status: true },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);
    assertSameBarbershop(user, existing.barbershopId);

    const shop = await prisma.barbershop.findUnique({
      where: { id: existing.barbershopId },
      select: { evolutionInstanceName: true },
    });

    const eligible = await prisma.salonClient.count({
      where: { barbershopId: existing.barbershopId, whatsapp: { not: "" } },
    });

    return reply.status(200).send({
      success: true,
      data: {
        eligible,
        whatsappConnected: Boolean(shop?.evolutionInstanceName?.trim()),
        postPublished: existing.status === "PUBLISHED",
      },
    });
  }

  /** Listagem paginada por status — gestão (abas Publicados/Agendados/Rascunhos). */
  async list(request: FastifyRequest, reply: FastifyReply) {
    const query = listPostsQuerySchema.parse(request.query);
    const user = request.user!;

    assertSameBarbershop(user, query.barbershopId);

    const where = {
      barbershopId: query.barbershopId,
      ...(query.status
        ? { status: query.status.toUpperCase() as "DRAFT" | "SCHEDULED" | "PUBLISHED" }
        : {}),
    };

    const [posts, total] = await Promise.all([
      prisma.feedPost.findMany({
        where,
        select: postSelect,
        orderBy: query.status === "scheduled"
          ? { scheduledFor: "asc" }
          : { createdAt: "desc" },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.feedPost.count({ where }),
    ]);

    return reply.status(200).send({
      success: true,
      data: posts.map(toPostResponse),
      meta: { total, page: query.page, limit: query.limit },
    });
  }

  /** Compat: rascunhos + agendados (legado do frontend antigo). */
  async listScheduled(request: FastifyRequest, reply: FastifyReply) {
    const { barbershopId } = listScheduledQuerySchema.parse(request.query);
    const user = request.user!;

    assertSameBarbershop(user, barbershopId);

    const posts = await prisma.feedPost.findMany({
      where: { barbershopId, status: { in: ["DRAFT", "SCHEDULED"] } },
      select: postSelect,
      orderBy: { scheduledFor: "asc" },
    });

    return reply
      .status(200)
      .send({ success: true, data: posts.map(toPostResponse) });
  }

  async getConfig(request: FastifyRequest, reply: FastifyReply) {
    const { barbershopId } = getConfigQuerySchema.parse(request.query);
    const user = request.user!;

    assertSameBarbershop(user, barbershopId);

    const barbershop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { autoPostEnabled: true },
    });
    if (!barbershop) throw new AppError("Barbearia não encontrada", 404);

    return reply
      .status(200)
      .send({ success: true, data: { autoPostEnabled: barbershop.autoPostEnabled } });
  }

  async saveConfig(request: FastifyRequest, reply: FastifyReply) {
    const body = saveConfigBodySchema.parse(request.body);
    const user = request.user!;

    assertSameBarbershop(user, body.barbershopId);

    const barbershop = await prisma.barbershop.update({
      where: { id: body.barbershopId },
      data: { autoPostEnabled: body.autoPostEnabled },
      select: { autoPostEnabled: true },
    });

    return reply
      .status(200)
      .send({ success: true, data: { autoPostEnabled: barbershop.autoPostEnabled } });
  }

  /** Remove rascunhos/agendados; publicados seguem o fluxo do feed. */
  async delete(request: FastifyRequest, reply: FastifyReply) {
    const { id } = postParamsSchema.parse(request.params);
    const user = request.user!;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, status: true },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);

    assertSameBarbershop(user, existing.barbershopId);

    if (existing.status === "PUBLISHED") {
      throw new AppError(
        "Posts publicados não podem ser removidos por aqui; use o feed",
        400
      );
    }

    const result = await prisma.feedPost.deleteMany({
      where: { id, barbershopId: existing.barbershopId, status: existing.status },
    });
    if (result.count === 0) {
      throw new AppError("O status do post mudou. Atualize a lista antes de excluir.", 409);
    }

    return reply
      .status(200)
      .send({ success: true, message: "Rascunho removido com sucesso" });
  }
}
