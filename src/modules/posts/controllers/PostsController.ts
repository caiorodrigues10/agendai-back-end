import { FastifyRequest, FastifyReply } from "fastify";
import { createHash } from "node:crypto";
import { prisma } from "@/libs/prismaClient";
import { Prisma } from "@prisma/client";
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
  listDesignsQuerySchema,
  designPreviewBodySchema,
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
import {
  persistPostImage,
  deletePostImage,
  type PersistedPostImage,
} from "../services/postImageStorageService";
import { getModuleLogger } from "@/shared/utils/logger";
import { whatsAppNotConnectedError } from "@/modules/barbershops/utils/shopEvolutionInstance";
import { defaultPostFormat, listPostTemplates, designV3Enabled } from "../services/postTemplates";
import { loadPostStockImage } from "../services/postStockImages";
import { assertOwnedPostVideo } from "../services/postVideoOwnership";
import { POST_PALETTES, listPostPalettes } from "../services/postPalettes";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { priceSplitLayers, type PriceSplitData } from "../templates/price-split/template";
import type { PriceSplitSizeKey } from "../templates/price-split/manifest";
import { resolveTokens, type PostTokens } from "../templates/_engine/tokens";
import type { RenderSpec } from "../templates/_engine/types";
import { renderPostSpec } from "@/shared/infra/worker/postRenderPool";
import { listDesignsForSegment, findDesign } from "../templates/_design/catalog";
import { buildDesignSpec, renderDesign } from "../templates/_design/renderDesign";
import {
  designDataSchema,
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
    designKey: post.designKey ?? undefined,
    designVersion: post.designVersion ?? undefined,
    designOverrides: post.designOverrides ?? undefined,
    designContent: post.designContent ?? undefined,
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
    select: { id: true, name: true, logoUrl: true, whatsapp: true, businessSegment: true },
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

function assertPostTemplateKey(templateKey: string): void {
  if (!listPostTemplates().some(template => template.key === templateKey)) {
    throw new AppError("Modelo de post não encontrado", 400);
  }
}

/** URL da miniatura com o salão em escopo (o rollout é por salão). */
function scopedThumbnailUrl(url: string | null, barbershopId: string): string | null {
  if (!url) return null;
  return `${url}?barbershopId=${encodeURIComponent(barbershopId)}`;
}

type DesignSelection = { key: string; version: number };

/**
 * Erro único de "gerador desligado" para o salão.
 *
 * O status é 404 (a rota inteira some do rollout — nunca 400/500) e o código
 * `DESIGN_V3_DISABLED` é estável: o frontend distingue "feature desligada" de
 * "post não encontrado" sem adivinhar pelo status.
 */
function designFeatureDisabledError(): AppError {
  return new AppError("Rota não encontrada", 404, undefined, "DESIGN_V3_DISABLED");
}

/**
 * Qualquer campo de design no payload exige a feature habilitada para o salão.
 *
 * Feature desligada responde 404 ("rota não encontrada"), igual ao catálogo e
 * à prévia: o frontend só entra em modo "design desligado" com 404 e nunca
 * trata o 404 como falha transitória.
 */
function assertDesignEnabled(hasDesignPayload: boolean, barbershopId: string): void {
  if (hasDesignPayload && !designV3Enabled(barbershopId)) {
    throw designFeatureDisabledError();
  }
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

/** Estilo/conteúdo de design sempre precisam de uma chave efetiva. */
function assertDesignPayloadHasKey(
  hasDesignPayload: boolean,
  hasDesignKey: boolean
): void {
  if (hasDesignPayload && !hasDesignKey) {
    throw new AppError("designKey é obrigatório para usar dados de design", 400);
  }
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
  const template = listPostTemplates().find(item => item.key === post.templateKey);
  if (!template) throw new AppError("Modelo de post não encontrado", 400);
  if (template.requiredMedia > 0 && !post.primaryMediaId) throw new AppError("Adicione uma foto própria para publicar este modelo", 400);
  if (template.requiredMedia > 1 && !post.secondaryMediaId) throw new AppError("Adicione as fotos de antes e depois para publicar este modelo", 400);
  await Promise.all([
    loadMediaDataUrl(post.primaryMediaId, post.barbershopId),
    loadMediaDataUrl(post.secondaryMediaId, post.barbershopId),
  ]);
}

type PriceSplitInput = {
  items: { name: string; price?: number | string | null }[];
  businessName?: string;
  whatsapp?: string | null;
  instagram?: string | null;
};

/** Formato do post → tamanho do manifesto price-split (portrait = 4:5). */
const PRICE_SPLIT_SIZE: Record<"square" | "portrait" | "story", PriceSplitSizeKey> = {
  square: "square",
  portrait: "feed-4x5",
  story: "story",
};

/** Preço flexível do editor ("45", "45,90", 45) → número ou null. */
function toPrice(value: number | string | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const parsed = Number(value.replace(",", ".").trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Normaliza a lista do editor: trim, preço numérico e descarta nome vazio. */
function normalizePriceItems(items: PriceSplitInput["items"]): { name: string; price: number | null }[] {
  return items
    .map(item => ({ name: item.name.trim(), price: toPrice(item.price) }))
    .filter(item => item.name);
}

/** Lê a lista price-split gravada em designOptions (edição de post existente). */
function readPriceSplit(designOptions: unknown): PriceSplitInput | undefined {
  if (typeof designOptions !== "object" || designOptions === null) return undefined;
  const value = (designOptions as { priceSplit?: unknown }).priceSplit;
  return value && typeof value === "object" ? (value as PriceSplitInput) : undefined;
}

/**
 * designOptions é o JSON único do post (foco/overlay + priceSplit). A lista
 * gravada só muda quando `priceSplit` vem no payload — trocar só o focal ou
 * uma foto não pode apagar os serviços já salvos.
 */
function mergeDesignOptions(
  current: unknown,
  designOptions: { focalX?: number; focalY?: number; overlay?: number } | null | undefined,
  priceSplit: PriceSplitInput | undefined
): Prisma.InputJsonValue | undefined {
  const currentObject = typeof current === "object" && current !== null ? (current as Record<string, unknown>) : undefined;
  const hasDesign = typeof designOptions === "object" && designOptions !== null;
  if (priceSplit === undefined && !hasDesign && !currentObject) return undefined;
  if (priceSplit === undefined && !hasDesign) return currentObject as Prisma.InputJsonValue | undefined;
  const base: Record<string, unknown> = hasDesign
    ? { ...(designOptions as Record<string, unknown>) }
    : { ...(currentObject ?? {}) };
  if (priceSplit !== undefined) base.priceSplit = priceSplit;
  else if (currentObject?.priceSplit !== undefined && base.priceSplit === undefined) {
    base.priceSplit = currentObject.priceSplit;
  }
  return base as Prisma.InputJsonValue;
}

/** Tokens do motor de camadas a partir da mesma paleta do catálogo v2. */
function priceSplitTokens(paletteKey?: string): PostTokens {
  const palette = POST_PALETTES.find(item => item.key === (paletteKey ?? "brand")) ?? POST_PALETTES[0];
  return resolveTokens({
    bg: palette.background,
    // painel = fundo: o fade da foto usa tokens.panel e precisa casar com o canvas.
    panel: palette.background,
    accent: palette.accent,
    text: palette.foreground,
    muted: palette.muted,
  });
}

/**
 * Renderiza o modelo price-split pelo motor de camadas (pool v2) e devolve
 * data-URL — mesma saída do fluxo SVG, então persistPostImage/consumidores
 * não mudam. Vazio na prévia vira placeholder; em salvar, 400.
 */
async function buildPriceSplitImage(
  barbershopId: string,
  opts: {
    title?: string | null;
    format?: "square" | "portrait" | "story";
    paletteKey?: string;
    designOptions?: { focalX?: number; focalY?: number } | undefined;
    priceSplit?: PriceSplitInput;
    primaryMediaId?: string | null;
    allowEmptyPriceItems?: boolean;
    renderPreview?: boolean;
  },
  ctx: Awaited<ReturnType<typeof loadPostContext>>,
  primaryImageUrl: string | null,
  logoDataUrl: string | null
) {
  const items = normalizePriceItems(opts.priceSplit?.items ?? []);
  if (!items.length && !opts.allowEmptyPriceItems) {
    throw new AppError("Adicione ao menos um serviço à lista de preços", 400);
  }
  const data: PriceSplitData = {
    title: opts.title ?? undefined,
    items: items.length ? items : [{ name: "Adicione seus serviços", price: null }],
    businessName: opts.priceSplit?.businessName?.trim() || ctx.barbershop.name,
    photoUrl: primaryImageUrl,
    logoUrl: logoDataUrl,
    whatsapp: opts.priceSplit?.whatsapp !== undefined ? opts.priceSplit.whatsapp : (ctx.barbershop.whatsapp || null),
    instagram: opts.priceSplit?.instagram ?? null,
    segment: ctx.barbershop.businessSegment,
    focal:
      opts.designOptions?.focalX !== undefined && opts.designOptions?.focalY !== undefined
        ? { x: opts.designOptions.focalX / 100, y: opts.designOptions.focalY / 100 }
        : undefined,
  };
  const size = PRICE_SPLIT_SIZE[opts.format ?? "portrait"];
  const tokens = priceSplitTokens(opts.paletteKey);
  const layers = priceSplitLayers(data, tokens, size);
  const spec: RenderSpec = {
    width: size === "story" ? 1080 : 1080,
    height: size === "story" ? 1920 : size === "square" ? 1080 : 1350,
    bg: tokens.bg,
    layers,
    // Saída decide sozinha (foto → JPEG q90; só tipografia → PNG).
    ...(opts.renderPreview ? { preview: true } : {}),
  };
  const result = await renderPostSpec(spec);
  return `data:${result.mimeType};base64,${result.buffer.toString("base64")}`;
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
    if (args.title === null) delete merged.headline;
    else merged.headline = args.title;
  }
  if (args.ctaText !== undefined && args.content?.cta === undefined) {
    if (args.ctaText === null) delete merged.cta;
    else merged.cta = args.ctaText;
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
  const data = designDataSchema.parse({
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
    /** Lista de preços do modelo price-split (contrato items[] ≤ 8). */
    priceSplit?: PriceSplitInput;
    /** Prévia aceita lista vazia (placeholder); salvar exige serviço. */
    allowEmptyPriceItems?: boolean;
    /** Prévia em 540/q78 (jpeg) em vez da arte final. */
    renderPreview?: boolean;
  }
) {
  const templateKey = opts.templateKey ?? "agenda-aberta";
  assertPostTemplateKey(templateKey);
  const format = opts.format ?? defaultPostFormat(templateKey);
  const { barbershop, services, schedule } = await loadPostContext(barbershopId);
  const title = opts.title ?? "Vem pra cá hoje!";
  const ctaText = opts.ctaText ?? defaultCtaText(opts.postMode);
  const [primaryImageUrl, secondaryImageUrl, logoDataUrl] = await Promise.all([
    loadMediaDataUrl(opts.primaryMediaId, barbershopId),
    loadMediaDataUrl(opts.secondaryMediaId, barbershopId),
    // Fetch shop logo URL and convert to data URL for the renderer
    barbershop.logoUrl
      ? loadExternalImageUrl(barbershop.logoUrl, {
          barbershopId,
          source: "barbershop-logo",
        })
      : Promise.resolve(null),
  ]);
  // price-split: motor de camadas (pool v2), não o fluxo SVG legado.
  if (templateKey === "price-split") {
    return buildPriceSplitImage(barbershopId, { ...opts, format }, { barbershop, services, schedule }, primaryImageUrl, logoDataUrl);
  }
  const template = listPostTemplates().find(item => item.key === templateKey) as { stockImageKey?: string } | undefined;
  const stockImageUrl = primaryImageUrl ? null : loadPostStockImage(template?.stockImageKey);
  const illustrativeBackground = Boolean(stockImageUrl && template?.stockImageKey?.startsWith("promo-"));
  const svg = buildPostSvg({
    shopName: barbershop.name,
    logoUrl: logoDataUrl,
    services,
    todaySchedule: schedule,
    postMode: opts.postMode,
    ctaText,
    title,
    templateKey,
    format,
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
    return reply.send({
      success: true,
      data: { imageUrl: await buildPostImage(query.barbershopId, { ...query, allowEmptyPriceItems: true, renderPreview: true }) },
    });
  }
  async templates(_request: FastifyRequest, reply: FastifyReply) {
    return reply.status(200).send({ success: true, data: listPostTemplates() });
  }

  async palettes(_request: FastifyRequest, reply: FastifyReply) {
    return reply.status(200).send({ success: true, data: listPostPalettes() });
  }

  /**
   * Catálogo de designs do segmento do salão (Fase 2, POST_DESIGN_V3).
   * O segmento é lido NO SERVIDOR — o cliente não escolhe a lista. ETag
   * (hash do payload) permite 304 no revalidate do editor.
   */
  async designs(request: FastifyRequest, reply: FastifyReply) {
    const query = listDesignsQuerySchema.parse(request.query);
    if (!designV3Enabled(query.barbershopId)) throw designFeatureDisabledError();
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
      thumbnailUrl: scopedThumbnailUrl(
        designThumbnailUrl(design.key, design.version),
        query.barbershopId,
      ),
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
   * A miniatura acompanha o rollout por salão: sem a feature habilitada para
   * o salão informado (`?barbershopId=`), a rota responde 404 — o gerador
   * inteiro fica invisível fora da allowlist.
   */
  async designThumbnail(request: FastifyRequest, reply: FastifyReply) {
    const { file } = request.params as { file: string };
    const query = request.query as { barbershopId?: string };
    if (!designV3Enabled(query.barbershopId)) throw designFeatureDisabledError();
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
    if (!designV3Enabled(body.barbershopId)) throw designFeatureDisabledError();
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
    const data = designDataSchema.parse({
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

  /** Pré-visualiza a imagem do post sem persistir nada. */
  async preview(request: FastifyRequest, reply: FastifyReply) {
    const query = previewPostQuerySchema.parse(request.query);
    assertSameBarbershop(request.user!, query.barbershopId);
    assertPostTemplateKey(query.templateKey);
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
      priceSplit: query.priceSplit,
      allowEmptyPriceItems: true,
      renderPreview: true,
    });
    return reply.status(200).send({ success: true, data: { imageUrl } });
  }

  /** Gera sugestões de título/CTA via IA (ou templates locais como fallback). */
  async generate(request: FastifyRequest, reply: FastifyReply) {
    const body = generatePostSchema.parse(request.body);
    const user = request.user!;

    assertSameBarbershop(user, body.barbershopId);

    try {
      const result = await generatePostContent(body);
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
    assertPostTemplateKey(body.templateKey ?? "agenda-aberta");
    const hasDesignPayload =
      body.designKey !== undefined ||
      body.designVersion !== undefined ||
      body.designOverrides !== undefined ||
      body.designContent !== undefined;
    assertDesignEnabled(hasDesignPayload, body.barbershopId);
    const designSelection = body.designKey
      ? resolveDesignSelection(body.designKey, body.designVersion)
      : null;
    assertDesignPayloadHasKey(hasDesignPayload, designSelection !== null);
    const designPolicy = designSelection
      ? await assertDesignAllowedForShop(body.barbershopId, designSelection)
      : null;
    const resolvedDesignContent = designSelection
      ? resolveOwnerDesignContent({
          content: body.designContent,
          title: body.title,
          ctaText: body.ctaText,
        })
      : null;
    const effectiveDesignContent = resolvedDesignContent
      ? minimizeDesignData(resolvedDesignContent, designPolicy?.advertisingRestricted === true)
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
      barbershopId: body.barbershopId, templateKey: body.templateKey ?? "agenda-aberta",
      primaryMediaId: body.primaryMediaId ?? null, secondaryMediaId: body.secondaryMediaId ?? null,
    });

    // Arte: design v3 (flag ligada + designKey) usa o pipeline de design;
    // senão, o caminho legado (template SVG / price-split / motor de camadas).
    let art: PersistedPostImage;
    const effectiveFormat = designSelection
      ? (body.format ?? "portrait")
      : (body.format ?? defaultPostFormat(body.templateKey ?? "agenda-aberta"));
    if (designSelection) {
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
      art = await persistPostImage(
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
    } else {
      art = await persistPostImage(
        body.barbershopId,
        await buildPostImage(body.barbershopId, {
          title: body.title,
          ctaText: body.ctaText,
          postMode: body.postMode,
          templateKey: body.templateKey ?? "agenda-aberta",
          format: body.format,
          paletteKey: body.paletteKey ?? "brand",
          designOptions: body.designOptions ?? undefined,
          primaryMediaId: body.primaryMediaId,
          secondaryMediaId: body.secondaryMediaId,
          priceSplit: body.priceSplit,
        })
      );
    }

    let post;
    try {
      post = await prisma.feedPost.create({
        data: {
          barbershopId: body.barbershopId,
          authorId: user.id,
          type: FEED_TYPE_MAP[body.type],
          title: designSelection
            ? body.title ?? null
            : body.title ?? "Vem pra cá hoje!",
          content: body.content,
          imageUrl: art.imageUrl,
          imageAssetName: art.imageAssetName,
          videoUrl: body.videoUrl ?? null,
          status,
          postMode: POST_MODE_MAP[body.postMode],
          ctaText: designSelection
            ? body.ctaText ?? null
            : body.ctaText ?? defaultCtaText(body.postMode),
          templateKey: body.templateKey ?? "agenda-aberta",
          format: effectiveFormat.toUpperCase() as "SQUARE" | "PORTRAIT" | "STORY",
          paletteKey: body.paletteKey ?? "brand",
          designOptions: mergeDesignOptions(undefined, body.designOptions, body.priceSplit),
          // Design v3 (flag POST_DESIGN_V3): versão imutável + overrides do dono.
          ...(designSelection
            ? {
                designKey: designSelection.key,
                designVersion: designSelection.version,
                designOverrides: (body.designOverrides ?? Prisma.JsonNull) as Prisma.InputJsonValue,
                designContent: (effectiveDesignContent ?? Prisma.JsonNull) as Prisma.InputJsonValue,
              }
            : {}),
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
      },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);

    assertSameBarbershop(user, existing.barbershopId);
    assertPostTemplateKey(body.templateKey ?? existing.templateKey);
    const hasDesignPayload =
      body.designKey !== undefined ||
      body.designVersion !== undefined ||
      body.designOverrides !== undefined ||
      body.designContent !== undefined;
    assertDesignEnabled(hasDesignPayload, existing.barbershopId);
    const effectiveDesignKey = body.designKey ?? existing.designKey ?? undefined;
    assertDesignPayloadHasKey(hasDesignPayload, effectiveDesignKey !== undefined);
    const designKeyChanged =
      body.designKey !== undefined && body.designKey !== existing.designKey;
    const designSelection = effectiveDesignKey
      ? resolveDesignSelection(
          effectiveDesignKey,
          body.designVersion,
          designKeyChanged ? null : existing.designVersion
        )
      : null;
    const designPolicy = designSelection
      ? await assertDesignAllowedForShop(existing.barbershopId, designSelection)
      : null;
    const visualChanged =
      body.title !== undefined ||
      body.ctaText !== undefined ||
      body.templateKey !== undefined ||
      body.format !== undefined ||
      body.paletteKey !== undefined ||
      body.designOptions !== undefined ||
      body.priceSplit !== undefined ||
      body.designKey !== undefined ||
      body.designVersion !== undefined ||
      body.designOverrides !== undefined ||
      body.designContent !== undefined ||
      body.primaryMediaId !== undefined ||
      body.secondaryMediaId !== undefined;
    const parsedExistingContent = designDataSchema.safeParse(existing.designContent);
    const resolvedDesignContent = designSelection
      ? resolveOwnerDesignContent({
          base: parsedExistingContent.success ? parsedExistingContent.data : null,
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
        (visualChanged && parsedExistingContent.success));

    assertOwnedPostVideo(body.videoUrl, existing.barbershopId);

    if (existing.status === "PUBLISHED" || existing.status === "SCHEDULED") await assertRequiredPostMedia({
      barbershopId: existing.barbershopId, templateKey: body.templateKey ?? existing.templateKey,
      primaryMediaId: body.primaryMediaId !== undefined ? body.primaryMediaId : existing.primaryMediaId,
      secondaryMediaId: body.secondaryMediaId !== undefined ? body.secondaryMediaId : existing.secondaryMediaId,
    });

    // Um post já nascido no gerador não pode voltar ao pipeline legado por
    // acidente. Edições apenas textuais continuam possíveis com a flag off.
    if (effectiveDesignKey && visualChanged && !designV3Enabled(existing.barbershopId)) {
      throw designFeatureDisabledError();
    }

    let art: PersistedPostImage | undefined;
    if (visualChanged) {
      const formatEnumToInput: Record<"SQUARE" | "PORTRAIT" | "STORY", "square" | "portrait" | "story"> = {
        SQUARE: "square",
        PORTRAIT: "portrait",
        STORY: "story",
      };
      const modeEnumToInput: Record<"QUEUE" | "APPOINTMENTS" | "BOTH", "queue" | "appointments" | "both"> = {
        QUEUE: "queue",
        APPOINTMENTS: "appointments",
        BOTH: "both",
      };
      const effectiveFormat =
        body.format ?? formatEnumToInput[(existing.format ?? "SQUARE") as "SQUARE" | "PORTRAIT" | "STORY"];
      // Post já é de design v3 (ou está trocando para) → pipeline de design.
      if (designSelection) {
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
      } else {
      art = await persistPostImage(
        existing.barbershopId,
        await buildPostImage(existing.barbershopId, {
        title: body.title !== undefined ? body.title : existing.title,
        ctaText: body.ctaText !== undefined ? body.ctaText : existing.ctaText,
        postMode: body.postMode ?? modeEnumToInput[existing.postMode as "QUEUE" | "APPOINTMENTS" | "BOTH"],
        templateKey: body.templateKey ?? existing.templateKey,
        format:
          body.format ?? formatEnumToInput[(existing.format ?? "SQUARE") as "SQUARE" | "PORTRAIT" | "STORY"],
        paletteKey: body.paletteKey ?? existing.paletteKey,
        designOptions:
          body.designOptions !== undefined
            ? body.designOptions ?? undefined
            : (existing.designOptions as { focalX?: number; focalY?: number; overlay?: number } | undefined) ?? undefined,
        priceSplit: body.priceSplit ?? readPriceSplit(existing.designOptions),
        primaryMediaId:
          body.primaryMediaId !== undefined
            ? body.primaryMediaId
            : existing.primaryMediaId,
        secondaryMediaId:
          body.secondaryMediaId !== undefined
            ? body.secondaryMediaId
            : existing.secondaryMediaId,
        })
      );
      }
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
          ...(body.templateKey && { templateKey: body.templateKey }),
          ...(body.format && { format: body.format.toUpperCase() as "SQUARE" | "PORTRAIT" | "STORY" }),
          ...(body.paletteKey && { paletteKey: body.paletteKey }),
          ...((body.designOptions !== undefined || body.priceSplit !== undefined) && {
            designOptions: mergeDesignOptions(existing.designOptions, body.designOptions, body.priceSplit),
          }),
          ...(designSelection && (body.designKey !== undefined || body.designVersion !== undefined)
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
