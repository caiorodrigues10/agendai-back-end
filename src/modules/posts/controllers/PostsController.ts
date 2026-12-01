import { FastifyRequest, FastifyReply } from "fastify";
import { createHash } from "node:crypto";
import { prisma } from "@/libs/prismaClient";
import { Prisma, type BusinessSegment } from "@prisma/client";
import { AppError } from "@/shared/errors/AppError";
import { FEED_TYPE_MAP } from "@/modules/feed/schemas/feedSchemas";
import {
  POST_MODE_MAP,
  createPostSchema,
  updatePostSchema,
  listScheduledQuerySchema,
  listPostsQuerySchema,
  schedulePostSchema,
  getConfigQuerySchema,
  saveConfigBodySchema,
  postParamsSchema,
  listDesignsQuerySchema,
  designPreviewBodySchema,
  legacyPostField,
} from "../schemas/postsSchemas";
import { broadcastPostToClients } from "../services/postBroadcastService";
import {
  persistPostImage,
  deletePostImage,
  type PersistedPostImage,
} from "../services/postImageStorageService";
import { getModuleLogger } from "@/shared/utils/logger";
import { whatsAppNotConnectedError } from "@/modules/barbershops/utils/shopEvolutionInstance";
import { assertOwnedPostVideo } from "../services/postVideoOwnership";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { adaptPostDesign, normalizeLegacyDesignContent } from "../services/legacyPostAdapter";
import {
  listDesignsForSegment,
  findDesign,
  findDesignIdentity,
  defaultDesignForSegment,
} from "../templates/_design/catalog";
import { buildDesignSpec, renderDesign } from "../templates/_design/renderDesign";
import {
  designDataSchema,
  designRenderDataSchema,
  publicDesignOverridesSchema,
  type DesignData,
  type DesignSegment,
} from "../templates/_design/spec";
import { minimizeDesignData } from "../templates/_design/contentPolicy";
import { getSkin } from "../templates/_design/skins";
import { designThumbnailUrl, loadDesignThumbnail } from "../services/designThumbnails";
import { isAdvertisingRestricted } from "@/shared/segments/advertising";
import {
  commercialBlocksForDesign,
  designPolicyReason,
  isDesignAllowedForSegment,
} from "../templates/_design/policy";
import {
  loadSecureExternalImage,
  safeImageHost,
  secureImageFailureReason,
} from "@/shared/services/secureImageLoader";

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
  designKey: true,
  designVersion: true,
  designOverrides: true,
  designContent: true,
  primaryMediaId: true,
  secondaryMediaId: true,
  author: { select: { name: true } },
  barbershop: {
    select: {
      businessSegment: true,
      name: true,
      whatsapp: true,
    },
  },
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
  designKey?: string | null;
  designVersion?: number | null;
  designOverrides?: unknown;
  designContent?: unknown;
  primaryMediaId: string | null;
  secondaryMediaId: string | null;
  author: { name: string } | null;
  barbershop?: {
    businessSegment: BusinessSegment;
    name: string;
    whatsapp: string | null;
  } | null;
};

/** Converte a linha do banco para o formato consumido pelo front. */
function toPostResponse(post: PostRow) {
  const adaptedDesign = adaptPostDesign({
    title: post.title,
    ctaText: post.ctaText,
    designOptions: post.designOptions,
    designContent: post.designContent,
    designKey: post.designKey,
    designVersion: post.designVersion,
    barbershop: post.barbershop ?? undefined,
  });

  return {
    id: post.id,
    barbershopId: post.barbershopId,
    type: ENUM_TO_INPUT[post.type],
    title: post.title ?? undefined,
    content: post.content,
    imageUrl: post.imageUrl ?? undefined,
    videoUrl: post.videoUrl ?? undefined,
    likes: post.likes,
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
    designKey: adaptedDesign.designKey,
    designVersion: adaptedDesign.designVersion,
    designOverrides: post.designOverrides ?? undefined,
    designContent: adaptedDesign.designContent ?? post.designContent ?? undefined,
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

/**
 * Rejeita o payload legado removido com HTTP 400.
 *
 * As colunas Prisma continuam existindo para leitura/migração dos posts
 * antigos, mas `templateKey`, `paletteKey`, `designOptions` e `priceSplit`
 * não são mais entrada de create/update.
 */
function assertNoLegacyPostFields(body: unknown): void {
  const field = legacyPostField(body);
  if (!field) return;
  throw new AppError(
    `O campo legado "${field}" foi removido; use o editor de Design v3.`,
    400
  );
}

async function assertShopWhatsAppConnected(barbershopId: string): Promise<void> {
  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { evolutionInstanceName: true },
  });
  if (!shop?.evolutionInstanceName?.trim()) throw whatsAppNotConnectedError();
}

/** Carrega o contexto do salão usado na arte (identidade + contato). */
async function loadPostContext(barbershopId: string) {
  const barbershop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { id: true, name: true, logoUrl: true, whatsapp: true, businessSegment: true },
  });
  if (!barbershop) throw new AppError("Barbearia não encontrada", 404);
  return { barbershop };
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
    const result = await loadSecureExternalImage(media.url);
    return `data:${result.mimeType};base64,${result.buffer.toString("base64")}`;
  } catch {
    throw new AppError("Não foi possível carregar a foto. Tente novamente antes de publicar.", 503);
  }
}

/**
 * Carrega uma imagem externa (logo do salão) como data-URI.
 *
 * Host fora da allowlist ou falha de carga NUNCA derrubam o post: o render
 * segue sem logo (o layout degrada para o monograma do nome). O log estruturado
 * carrega apenas o host e o motivo — nunca a URL completa.
 */
async function loadExternalImageUrl(
  url: string,
  context: { barbershopId: string; source: "barbershop-logo" | "design-logo" }
): Promise<string | null> {
  try {
    const result = await loadSecureExternalImage(url);
    return `data:${result.mimeType};base64,${result.buffer.toString("base64")}`;
  } catch (error) {
    logger.warn(
      {
        barbershopId: context.barbershopId,
        source: context.source,
        host: safeImageHost(url),
        reason: secureImageFailureReason(error),
      },
      "Logo não pôde ser carregada; render seguirá sem logo",
    );
    return null;
  }
}

/**
 * Mídia obrigatória dos modelos legados (compatibilidade de leitura).
 *
 * O catálogo `postTemplates` foi removido junto com o gerador legado, mas a
 * exigência histórica de fotos para publicar/agendar posts antigos continua
 * valendo. Só as 4 chaves que exigiam foto própria entraram aqui:
 * `antes-depois` (2 fotos), `transformacao`, `profissional-destaque` e
 * `editorial-minimalista` (1 foto cada). Qualquer outra chave legada — inclusive
 * `price-split`, que saiu do catálogo — não exige mídia.
 */
const LEGACY_REQUIRED_MEDIA: Record<string, 1 | 2> = {
  "antes-depois": 2,
  transformacao: 1,
  "profissional-destaque": 1,
  "editorial-minimalista": 1,
};

/** Quantidade de fotos obrigatória para a chave legada gravada no post. */
function legacyRequiredMedia(templateKey: string | null | undefined): 0 | 1 | 2 {
  if (!templateKey) return 0;
  return LEGACY_REQUIRED_MEDIA[templateKey] ?? 0;
}

type DesignSelection = { key: string; version: number };

/**
 * Design público padrão do salão.
 *
 * É a chave real usada para criar posts legados e para adaptar posts antigos
 * ao editor novo. A seleção respeita segmento e restrição de publicidade;
 * famílias `draft` nunca entram por este caminho.
 */
async function resolveDefaultDesignSelection(barbershopId: string): Promise<DesignSelection> {
  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { businessSegment: true },
  });
  if (!shop) throw new AppError("Barbearia não encontrada", 404);
  const segment = shop.businessSegment as DesignSegment;
  const design = defaultDesignForSegment(segment, {
    advertisingRestricted: isAdvertisingRestricted(shop.businessSegment),
  });
  if (!design) throw new AppError("Nenhum design disponível para este salão", 400);
  return { key: design.key, version: design.version };
}

/**
 * Resolve a combinação exata de chave/versão uma única vez. A versão explícita
 * tem precedência; ao editar o mesmo design, a versão salva é preservada (R2).
 * Ao trocar a chave, a versão mais recente da nova chave é usada.
 */
function resolveDesignSelection(
  key: string,
  requestedVersion?: number,
  preservedVersion?: number | null
): DesignSelection {
  const version = requestedVersion ?? preservedVersion ?? undefined;
  const design = version === undefined ? findDesign(key) : findDesign(key, version);
  if (!design) {
    throw new AppError(
      requestedVersion === undefined
        ? "Design não encontrado no catálogo"
        : `Versão ${requestedVersion} do design não encontrada no catálogo`,
      400
    );
  }
  return { key: design.key, version: design.version };
}

/**
 * Aplica a mesma política do catálogo à prévia/create/update. O segmento e o
 * gate vêm do banco/config; o cliente não pode escolher um design de outro
 * segmento nem um design comercial para um segmento restringido.
 */
async function assertDesignAllowedForShop(
  barbershopId: string,
  selection: DesignSelection
): Promise<{ advertisingRestricted: boolean }> {
  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { businessSegment: true },
  });
  if (!shop) throw new AppError("Barbearia não encontrada", 404);
  const design = findDesign(selection.key, selection.version);
  if (!design) throw new AppError("Design não encontrado no catálogo", 400);
  const policy = {
    advertisingRestricted: isAdvertisingRestricted(shop.businessSegment),
  };
  if (!isDesignAllowedForSegment(design, shop.businessSegment as DesignSegment, policy)) {
    const reason = designPolicyReason(design, shop.businessSegment as DesignSegment, policy);
    throw new AppError(
      reason === "advertising"
        ? "Design não disponível para publicidade neste segmento"
        : reason === "status"
          ? "Design indisponível neste segmento"
          : "Design não disponível para este segmento",
      400
    );
  }
  return policy;
}

async function assertRequiredPostMedia(post: { barbershopId: string; templateKey: string; primaryMediaId: string | null; secondaryMediaId: string | null }) {
  // Um post antigo pode guardar uma chave que saiu do catálogo (por exemplo,
  // `price-split`). Ele continua publicável/agendável e as mídias vinculadas
  // continuam sendo validadas; a chave legada não pode publicar arte nova.
  const requiredMedia = legacyRequiredMedia(post.templateKey);
  if (requiredMedia > 0 && !post.primaryMediaId) throw new AppError("Adicione uma foto própria para publicar este modelo", 400);
  if (requiredMedia > 1 && !post.secondaryMediaId) throw new AppError("Adicione as fotos de antes e depois para publicar este modelo", 400);
  await Promise.all([
    loadMediaDataUrl(post.primaryMediaId, post.barbershopId),
    loadMediaDataUrl(post.secondaryMediaId, post.barbershopId),
  ]);
}

/** Normaliza texto do dono para o limite canônico do bloco Design v3. */
function fitDesignText(value: string, maxLength: number): string | undefined {
  const normalized = value.trim();
  return normalized ? normalized.slice(0, maxLength) : undefined;
}

/**
 * Normaliza o conteúdo do dono usado na arte.
 *
 * `designContent` substitui o objeto inteiro quando enviado. Os campos legados
 * `title`/`ctaText` entram apenas quando explicitamente enviados na requisição
 * e a chave canônica não foi informada; nunca usamos o título/CTA padrão já
 * gravado no post como fallback, pois isso renderizaria conteúdo sintético.
 */
function resolveOwnerDesignContent(args: {
  base?: DesignData | null;
  content?: DesignData;
  title?: string | null;
  ctaText?: string | null;
}): DesignData | null {
  const source = args.content !== undefined ? args.content : (args.base ?? {});
  const merged: Record<string, unknown> = { ...source };

  if (args.title !== undefined && args.content?.headline === undefined) {
    if (args.title === null) {
      delete merged.headline;
    } else {
      const headline = fitDesignText(args.title, 200);
      if (headline) merged.headline = headline;
      else delete merged.headline;
    }
  }
  if (args.ctaText !== undefined && args.content?.cta === undefined) {
    if (args.ctaText === null) {
      delete merged.cta;
    } else {
      const cta = fitDesignText(args.ctaText, 60);
      if (cta) merged.cta = cta;
      else delete merged.cta;
    }
  }

  const parsed = designDataSchema.parse(merged);
  return Object.keys(parsed).length > 0 ? parsed : null;
}

/**
 * Arte final de um post com design v3: monta `DesignData` com o conteúdo
 * explícito do dono, os dados do salão e a mídia selecionada, e roda o
 * pipeline de design (resolve 2 passos → pool). Prévia usa `preview: true`.
 */
function hasDesignField(data: DesignData, field: keyof DesignData): boolean {
  return Object.prototype.hasOwnProperty.call(data, field);
}

async function buildDesignPostImage(
  barbershopId: string,
  opts: {
    designKey: string;
    designVersion?: number;
    designOverrides?: unknown;
    format?: "square" | "portrait" | "story";
    primaryMediaId?: string | null;
    /** Conteúdo do dono persistido no post (serviços, promo, validade…). */
    designContent?: DesignData | null;
    renderPreview?: boolean;
  },
  ctx: Awaited<ReturnType<typeof loadPostContext>>,
  primaryImageUrl: string | null,
  logoDataUrl: string | null
) {
  const content = opts.designContent ?? {};
  // `designRenderDataSchema`: `photoUrl`/`logoUrl` abaixo podem ser `data:`
  // URI baixados pelo servidor (não têm o teto do cliente). A entrada do
  // dono já foi validada por `designDataSchema` nas rotas de create/update.
  const data = designRenderDataSchema.parse({
    ...content,
    businessName: content.businessName ?? ctx.barbershop.name,
    // null explícito suprime o fallback; a ausência do campo o mantém.
    whatsapp: hasDesignField(content, "whatsapp")
      ? content.whatsapp ?? null
      : ctx.barbershop.whatsapp ?? null,
    photoUrl: hasDesignField(content, "photoUrl")
      ? content.photoUrl ?? null
      : primaryImageUrl ?? undefined,
    logoUrl: hasDesignField(content, "logoUrl")
      ? content.logoUrl ?? null
      : logoDataUrl ?? undefined,
  });
  const overrides = opts.designOverrides
    ? publicDesignOverridesSchema.parse(opts.designOverrides)
    : null;
  const { result } = await renderDesign({
    designKey: opts.designKey,
    designVersion: opts.designVersion,
    segment: ctx.barbershop.businessSegment as DesignSegment,
    overrides,
    data,
    format: opts.format ?? "portrait",
    advertisingRestricted: isAdvertisingRestricted(ctx.barbershop.businessSegment),
    ...(opts.renderPreview ? { preview: true } : {}),
  });
  return `data:${result.mimeType};base64,${result.buffer.toString("base64")}`;
}

export class PostsController {
  /**
   * Catálogo de designs do segmento do salão.
   * O segmento é lido NO SERVIDOR — o cliente não escolhe a lista. ETag
   * (hash do payload) permite 304 no revalidate do editor.
   */
  async designs(request: FastifyRequest, reply: FastifyReply) {
    const query = listDesignsQuerySchema.parse(request.query);
    assertSameBarbershop(request.user!, query.barbershopId);

    const shop = await prisma.barbershop.findUnique({
      where: { id: query.barbershopId },
      select: { businessSegment: true },
    });
    if (!shop) throw new AppError("Barbearia não encontrada", 404);

    const segment = shop.businessSegment as DesignSegment;
    const advertisingRestricted = isAdvertisingRestricted(shop.businessSegment);
    const designs = listDesignsForSegment(segment, {
      advertisingRestricted,
    });

    const skin = getSkin(segment);
    const payload = designs.map(design => ({
      key: design.key,
      version: design.version,
      layoutId: design.layoutId,
      variant: design.variant,
      slots: design.slots ?? {},
      editable: design.editable,
      commercialBlocks: commercialBlocksForDesign(design, advertisingRestricted),
      vocabulary: skin.vocabulary,
      heroIcon: skin.heroIcon,
      thumbnailUrl: designThumbnailUrl(design.key, design.version),
    }));
    const etag = `"${createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 32)}"`;

    if (request.headers["if-none-match"] === etag) {
      return reply
        .status(304)
        .header("ETag", etag)
        .header("Cache-Control", "private, no-cache")
        .send();
    }
    return reply
      .status(200)
      .header("ETag", etag)
      .header("Cache-Control", "private, no-cache")
      .send({
        success: true,
        data: {
          segment,
          advertisingRestricted,
          icons: [...skin.icons],
          designs: payload,
          etag,
        },
      });
  }

  /**
   * Miniatura estática imutável do catálogo. O nome do arquivo é o SHA-256
   * dos bytes; a rota valida o manifesto antes de tocar o disco.
   *
   * A URL é pública e não carrega o salão: o arquivo é o mesmo para todos.
   * A proteção editorial continua no status `active` do design.
   */
  async designThumbnail(request: FastifyRequest, reply: FastifyReply) {
    const { file } = request.params as { file: string };
    const thumbnail = loadDesignThumbnail(file);
    if (!thumbnail) throw new AppError("Miniatura não encontrada", 404);
    // Miniatura acompanha o gate do catálogo: famílias em revisão (`draft`)
    // não são servidas, mesmo que o nome do arquivo seja conhecido.
    const thumbnailDesign = findDesign(
      thumbnail.entry.designKey,
      thumbnail.entry.version,
    );
    if (!thumbnailDesign || thumbnailDesign.status !== "active") {
      throw new AppError("Miniatura não encontrada", 404);
    }
    const etag = `"${thumbnail.entry.sha256}"`;
    const cacheControl = "public, max-age=31536000, immutable";
    if (request.headers["if-none-match"] === etag) {
      return reply
        .status(304)
        .header("Cache-Control", cacheControl)
        .header("ETag", etag)
        .send();
    }
    return reply
      .status(200)
      .header("Content-Type", "image/jpeg")
      .header("Cache-Control", cacheControl)
      .header("ETag", etag)
      .send(thumbnail.buffer);
  }

  /**
   * Prévia de um design em 540px + `warnings[]` (contraste, truncamento,
   * QR não renderizado…). Não persiste nada — o salvamento vai por
   * create/update com os 4 campos de design.
   */
  async designPreview(request: FastifyRequest, reply: FastifyReply) {
    const body = designPreviewBodySchema.parse(request.body);
    assertSameBarbershop(request.user!, body.barbershopId);
    const selection = resolveDesignSelection(body.designKey, body.designVersion);
    await assertDesignAllowedForShop(body.barbershopId, selection);

    const shop = await prisma.barbershop.findUnique({
      where: { id: body.barbershopId },
      select: { businessSegment: true, name: true, logoUrl: true, whatsapp: true },
    });
    if (!shop) throw new AppError("Barbearia não encontrada", 404);

    const bodyData = body.data ? designDataSchema.parse(body.data) : {};
    const suppressShopLogo = hasDesignField(bodyData, "logoUrl") && bodyData.logoUrl === null;
    const logoDataUrl =
      !suppressShopLogo && shop.logoUrl
        ? await loadExternalImageUrl(shop.logoUrl, {
            barbershopId: body.barbershopId,
            source: "barbershop-logo",
          })
        : null;
    const data = designRenderDataSchema.parse({
      ...bodyData,
      businessName: bodyData.businessName ?? shop.name,
      whatsapp: hasDesignField(bodyData, "whatsapp")
        ? bodyData.whatsapp ?? null
        : shop.whatsapp ?? null,
      logoUrl: hasDesignField(bodyData, "logoUrl")
        ? bodyData.logoUrl ?? null
        : logoDataUrl ?? undefined,
    });
    const { result, warnings, suggestions } = await renderDesign({
      designKey: selection.key,
      designVersion: selection.version,
      segment: shop.businessSegment as DesignSegment,
      overrides: body.overrides ?? null,
      data,
      format: body.format ?? "portrait",
      advertisingRestricted: isAdvertisingRestricted(shop.businessSegment),
      preview: true,
    });

    return reply.status(200).send({
      success: true,
      data: {
        imageUrl: `data:${result.mimeType};base64,${result.buffer.toString("base64")}`,
        warnings,
        suggestions,
        width: 540,
      },
    });
  }

  /**
   * Cria um post. Por padrão nasce como DRAFT — publicação e agendamento
   * têm rotas de ação explícitas. Nunca dispara WhatsApp aqui.
   */
  async create(request: FastifyRequest, reply: FastifyReply) {
    const user = request.user!;
    assertNoLegacyPostFields(request.body);
    const body = createPostSchema.parse(request.body);

    assertSameBarbershop(user, body.barbershopId);
    if (body.designVersion !== undefined && body.designKey === undefined) {
      throw new AppError("designKey é obrigatório para informar designVersion", 400);
    }
    // Todo post novo nasce no Design v3: o payload legado não é mais aceito
    // e a família pública padrão do segmento é usada quando não há designKey.
    const designSelection = body.designKey
      ? resolveDesignSelection(body.designKey, body.designVersion)
      : await resolveDefaultDesignSelection(body.barbershopId);
    const designPolicy = await assertDesignAllowedForShop(body.barbershopId, designSelection);
    const resolvedDesignContent = resolveOwnerDesignContent({
      content: body.designContent,
      title: body.title,
      ctaText: body.ctaText,
    });
    const effectiveDesignContent = resolvedDesignContent
      ? minimizeDesignData(resolvedDesignContent, designPolicy.advertisingRestricted)
      : null;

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

    if (parsedScheduledFor) await assertRequiredPostMedia({
      barbershopId: body.barbershopId, templateKey: "agenda-aberta",
      primaryMediaId: body.primaryMediaId ?? null, secondaryMediaId: body.secondaryMediaId ?? null,
    });

    // Arte: o Design v3 é o único caminho de persistência da imagem.
    const effectiveFormat = body.format ?? "portrait";
    const ctx = await loadPostContext(body.barbershopId);
    const [primaryImageUrl, logoDataUrl] = await Promise.all([
      loadMediaDataUrl(body.primaryMediaId, body.barbershopId),
      ctx.barbershop.logoUrl &&
      !(effectiveDesignContent && hasDesignField(effectiveDesignContent, "logoUrl") && effectiveDesignContent.logoUrl === null)
        ? loadExternalImageUrl(ctx.barbershop.logoUrl, {
            barbershopId: body.barbershopId,
            source: "barbershop-logo",
          })
        : Promise.resolve(null),
    ]);
    const art = await persistPostImage(
      body.barbershopId,
      await buildDesignPostImage(
        body.barbershopId,
        {
          designKey: designSelection.key,
          designVersion: designSelection.version,
          designOverrides: body.designOverrides,
          format: effectiveFormat,
          designContent: effectiveDesignContent,
          primaryMediaId: body.primaryMediaId,
        },
        ctx,
        primaryImageUrl,
        logoDataUrl
      )
    );

    let post;
    try {
      post = await prisma.feedPost.create({
        data: {
          barbershopId: body.barbershopId,
          authorId: user.id,
          type: FEED_TYPE_MAP[body.type],
          // `title`/`ctaText` guardam o que o dono digitou — nunca um texto
          // sintético. A leitura pública usa `designContent` como fallback
          // quando a coluna está vazia.
          title: body.title ?? null,
          content: body.content,
          imageUrl: art.imageUrl,
          imageAssetName: art.imageAssetName,
          videoUrl: body.videoUrl ?? null,
          status,
          postMode: POST_MODE_MAP[body.postMode],
          ctaText: body.ctaText ?? null,
          // Colunas legadas preservadas por compatibilidade de leitura.
          templateKey: "agenda-aberta",
          format: effectiveFormat.toUpperCase() as "SQUARE" | "PORTRAIT" | "STORY",
          paletteKey: "brand",
          designOptions: Prisma.JsonNull,
          // Design v3: versão imutável + overrides e conteúdo do dono.
          designKey: designSelection.key,
          designVersion: designSelection.version,
          designOverrides: (body.designOverrides ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          designContent: (effectiveDesignContent ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          primaryMediaId: body.primaryMediaId ?? null,
          secondaryMediaId: body.secondaryMediaId ?? null,
          scheduledFor: parsedScheduledFor,
          publishedAt: null,
        },
        select: postSelect,
      });
    } catch (err) {
      // Compensação: arte subiu mas o post não foi gravado — remove o asset
      // órfão antes de propagar (o usuário pode tentar salvar de novo).
      if (art.imageAssetName) await deletePostImage(art.imageAssetName);
      throw err;
    }

    return reply.status(201).send({ success: true, data: toPostResponse(post) });
  }

  /**
   * Edita conteúdo/mídia/opções visuais. Se algo visual mudou, regenera a
   * imagem ANTES de salvar; se a geração falhar, o post fica intacto.
   * Transições de status NÃO acontecem aqui — usar as rotas de ação.
   */
  async update(request: FastifyRequest, reply: FastifyReply) {
    const { id } = postParamsSchema.parse(request.params);
    assertNoLegacyPostFields(request.body);
    const body = updatePostSchema.parse(request.body);
    const user = request.user!;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: {
        id: true,
        barbershopId: true,
        status: true,
        title: true,
        ctaText: true,
        postMode: true,
        templateKey: true,
        format: true,
        paletteKey: true,
        designOptions: true,
        designKey: true,
        designVersion: true,
        designOverrides: true,
        designContent: true,
        primaryMediaId: true,
        secondaryMediaId: true,
        imageAssetName: true,
        barbershop: {
          select: {
            businessSegment: true,
            name: true,
            whatsapp: true,
          },
        },
      },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);

    assertSameBarbershop(user, existing.barbershopId);
    if (
      body.designVersion !== undefined &&
      body.designKey === undefined &&
      !existing.designKey
    ) {
      throw new AppError("designKey é obrigatório para informar designVersion", 400);
    }
    const effectiveDesignKey = body.designKey ?? existing.designKey ?? undefined;
    const designKeyChanged =
      body.designKey !== undefined && body.designKey !== existing.designKey;
    const visualChanged =
      body.title !== undefined ||
      body.ctaText !== undefined ||
      body.format !== undefined ||
      body.designKey !== undefined ||
      body.designVersion !== undefined ||
      body.designOverrides !== undefined ||
      body.designContent !== undefined ||
      body.primaryMediaId !== undefined ||
      body.secondaryMediaId !== undefined;
    const storedDesignIdentity = existing.designKey
      ? findDesignIdentity(existing.designKey, existing.designVersion ?? undefined)
      : undefined;
    const storedDesignUnavailable = Boolean(existing.designKey) && !storedDesignIdentity;
    const explicitlySelectedDesign =
      body.designKey !== undefined || body.designVersion !== undefined;

    // Uma alteração visual de post legado migra a arte para o Design v3. Uma
    // edição apenas textual preserva a arte já materializada.
    //
    // Se a identidade salva não existe mais no catálogo, o update visual cai
    // para uma família active do segmento. Uma escolha explícita do cliente,
    // uma família draft ou uma família fora do segmento continuam estritas e
    // retornam HTTP 400 — o fallback serve apenas para posts antigos cuja
    // designKey foi removida pelo próprio catálogo.
    let designSelection: DesignSelection | null;
    if (explicitlySelectedDesign) {
      designSelection = effectiveDesignKey
        ? resolveDesignSelection(
            effectiveDesignKey,
            body.designVersion,
            designKeyChanged ? null : existing.designVersion
          )
        : null;
    } else if (storedDesignUnavailable) {
      designSelection = visualChanged
        ? await resolveDefaultDesignSelection(existing.barbershopId)
        : null;
    } else if (effectiveDesignKey) {
      designSelection = resolveDesignSelection(
        effectiveDesignKey,
        body.designVersion,
        designKeyChanged ? null : existing.designVersion
      );
    } else {
      designSelection = visualChanged
        ? await resolveDefaultDesignSelection(existing.barbershopId)
        : null;
    }
    const designPolicy = designSelection
      ? await assertDesignAllowedForShop(existing.barbershopId, designSelection)
      : null;
    const designIdentityChanged =
      designSelection !== null &&
      (designSelection.key !== existing.designKey ||
        designSelection.version !== existing.designVersion);
    const parsedExistingContent = designDataSchema.safeParse(existing.designContent);
    // Conteúdo Design v3 válido tem precedência. Quando a identidade salva
    // saiu do catálogo, os campos legados preenchem as lacunas para que o
    // editor novo ainda consiga abrir o post.
    const legacyBaseContent = storedDesignIdentity
      ? parsedExistingContent.success
        ? parsedExistingContent.data
        : null
      : normalizeLegacyDesignContent({
          title: existing.title,
          ctaText: existing.ctaText,
          designOptions: existing.designOptions,
          designContent: existing.designContent,
          barbershop: existing.barbershop,
        });
    const resolvedDesignContent = designSelection
      ? resolveOwnerDesignContent({
          base: legacyBaseContent,
          content: body.designContent,
          title: body.title,
          ctaText: body.ctaText,
        })
      : null;
    const effectiveDesignContent = resolvedDesignContent
      ? minimizeDesignData(resolvedDesignContent, designPolicy?.advertisingRestricted === true)
      : null;
    // Invariante do contexto restrito: qualquer atualização visual de um post
    // de design regrava o conteúdo já minimizado (preço/promoção/validade
    // nunca persistem em segmento restrito, mesmo quando o corpo não trouxe
    // `designContent`). Se o conteúdo existente não parsear, mantemos o que
    // está gravado em vez de sobrescrevê-lo com um objeto vazio.
    const shouldPersistDesignContent =
      designSelection !== null &&
      (body.designContent !== undefined ||
        body.title !== undefined ||
        body.ctaText !== undefined ||
        (visualChanged && legacyBaseContent !== null));

    assertOwnedPostVideo(body.videoUrl, existing.barbershopId);

    if (existing.status === "PUBLISHED" || existing.status === "SCHEDULED") await assertRequiredPostMedia({
      barbershopId: existing.barbershopId, templateKey: existing.templateKey,
      primaryMediaId: body.primaryMediaId !== undefined ? body.primaryMediaId : existing.primaryMediaId,
      secondaryMediaId: body.secondaryMediaId !== undefined ? body.secondaryMediaId : existing.secondaryMediaId,
    });

    let art: PersistedPostImage | undefined;
    if (visualChanged) {
      const formatEnumToInput: Record<"SQUARE" | "PORTRAIT" | "STORY", "square" | "portrait" | "story"> = {
        SQUARE: "square",
        PORTRAIT: "portrait",
        STORY: "story",
      };
      const effectiveFormat =
        body.format ?? formatEnumToInput[(existing.format ?? "SQUARE") as "SQUARE" | "PORTRAIT" | "STORY"];
      if (!designSelection) {
        throw new AppError("Não foi possível resolver o design do post", 400);
      }
      const ctx = await loadPostContext(existing.barbershopId);
      const [primaryImageUrl, logoDataUrl] = await Promise.all([
        loadMediaDataUrl(
          body.primaryMediaId !== undefined ? body.primaryMediaId : existing.primaryMediaId,
          existing.barbershopId
        ),
        ctx.barbershop.logoUrl &&
      !(effectiveDesignContent && hasDesignField(effectiveDesignContent, "logoUrl") && effectiveDesignContent.logoUrl === null)
        ? loadExternalImageUrl(ctx.barbershop.logoUrl, {
            barbershopId: existing.barbershopId,
            source: "barbershop-logo",
          })
        : Promise.resolve(null),
      ]);
      art = await persistPostImage(
        existing.barbershopId,
        await buildDesignPostImage(
          existing.barbershopId,
          {
            designKey: designSelection.key,
            designVersion: designSelection.version,
            designOverrides:
              body.designOverrides !== undefined ? body.designOverrides : existing.designOverrides ?? undefined,
            format: effectiveFormat,
            designContent: effectiveDesignContent,
            primaryMediaId:
              body.primaryMediaId !== undefined ? body.primaryMediaId : existing.primaryMediaId,
          },
          ctx,
          primaryImageUrl,
          logoDataUrl
        )
      );
    }

    let post;
    try {
      post = await prisma.feedPost.update({
        where: { id },
        data: {
          ...(body.title !== undefined && { title: body.title }),
          ...(body.ctaText !== undefined && { ctaText: body.ctaText }),
          ...(body.content !== undefined && { content: body.content }),
          ...(body.videoUrl !== undefined && { videoUrl: body.videoUrl }),
          ...(body.postMode && { postMode: POST_MODE_MAP[body.postMode] }),
          ...(body.format && { format: body.format.toUpperCase() as "SQUARE" | "PORTRAIT" | "STORY" }),
          ...(designSelection && (!existing.designKey || body.designKey !== undefined || body.designVersion !== undefined || designIdentityChanged)
            ? {
                designKey: designSelection.key,
                designVersion: designSelection.version,
              }
            : {}),
          ...(body.designOverrides !== undefined
            ? { designOverrides: (body.designOverrides ?? Prisma.JsonNull) as Prisma.InputJsonValue }
            : {}),
          ...(shouldPersistDesignContent
            ? {
                designContent: (effectiveDesignContent ??
                  Prisma.JsonNull) as Prisma.InputJsonValue,
              }
            : {}),
          ...(body.primaryMediaId !== undefined && { primaryMediaId: body.primaryMediaId }),
          ...(body.secondaryMediaId !== undefined && { secondaryMediaId: body.secondaryMediaId }),
          ...(art && { imageUrl: art.imageUrl, imageAssetName: art.imageAssetName }),
        },
        select: postSelect,
      });
    } catch (err) {
      // Compensação: arte subiu mas a gravação falhou — remove o asset novo
      // (o antigo continua válido no banco).
      if (art?.imageAssetName) await deletePostImage(art.imageAssetName);
      throw err;
    }

    // Arte nova gravada com sucesso: remove o asset anterior, se era nosso.
    // `imageAssetName` nulo (legado base64/URL externa) não destrói nada.
    if (art?.imageAssetName && existing.imageAssetName && existing.imageAssetName !== art.imageAssetName) {
      await deletePostImage(existing.imageAssetName);
    }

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
      select: { id: true, barbershopId: true, status: true, templateKey: true, primaryMediaId: true, secondaryMediaId: true },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);
    assertSameBarbershop(user, existing.barbershopId);

    await assertRequiredPostMedia(existing);

    const result = await prisma.feedPost.updateMany({
      where: { id, status: { in: ["DRAFT", "SCHEDULED"] } },
      data: { status: "PUBLISHED", publishedAt: new Date(), scheduledFor: null },
    });
    if (result.count === 0) {
      throw new AppError("Este post já está publicado", 409);
    }

    const post = await prisma.feedPost.findUnique({ where: { id }, select: postSelect });
    return reply.status(200).send({ success: true, data: toPostResponse(post!) });
  }

  /** Agenda (ou reagenda) um post. Requer horário futuro (persistido em UTC). */
  async schedule(request: FastifyRequest, reply: FastifyReply) {
    const { id } = postParamsSchema.parse(request.params);
    const body = schedulePostSchema.parse(request.body);
    const user = request.user!;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, status: true, templateKey: true, primaryMediaId: true, secondaryMediaId: true },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);
    assertSameBarbershop(user, existing.barbershopId);

    await assertRequiredPostMedia(existing);

    const when = new Date(body.scheduledFor);
    if (when.getTime() <= Date.now()) {
      throw new AppError("O agendamento precisa estar no futuro", 400);
    }

    const post = await prisma.feedPost.update({
      where: { id },
      data: { status: "SCHEDULED", scheduledFor: when, publishedAt: null },
      select: postSelect,
    });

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

    const post = await prisma.feedPost.update({
      where: { id },
      data: { status: "DRAFT", scheduledFor: null },
      select: postSelect,
    });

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
        existing.title ?? "Novo post",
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
      select: { id: true, barbershopId: true, status: true, imageAssetName: true },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);

    assertSameBarbershop(user, existing.barbershopId);

    if (existing.status === "PUBLISHED") {
      throw new AppError(
        "Posts publicados não podem ser removidos por aqui; use o feed",
        400
      );
    }

    await prisma.feedPost.delete({ where: { id } });
    // Limpeza best-effort do asset (nulo no legado base64 = no-op).
    if (existing.imageAssetName) await deletePostImage(existing.imageAssetName);

    return reply
      .status(200)
      .send({ success: true, message: "Rascunho removido com sucesso" });
  }
}
