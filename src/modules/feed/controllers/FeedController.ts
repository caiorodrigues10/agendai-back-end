import { FastifyRequest, FastifyReply } from "fastify";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import {
  FEED_TYPE_MAP,
  createFeedPostSchema,
  updateFeedPostSchema,
  listFeedQuerySchema,
} from "../schemas/feedSchemas";
import { publishedPostWhere } from "../social/socialRepository";
import { resolvePublicPostText } from "../publicPostText";
import {
  persistPostImage,
  deletePostImage,
  type PersistedPostImage,
} from "@/modules/posts/services/postImageStorageService";

const feedSelect = {
  id: true,
  barbershopId: true,
  type: true,
  title: true,
  content: true,
  imageUrl: true,
  videoUrl: true,
  format: true,
  _count: { select: { comments: true } },
  likes: true,
  createdAt: true,
  status: true,
  scheduledFor: true,
  publishedAt: true,
  primaryMediaId: true,
  secondaryMediaId: true,
  postMode: true,
  ctaText: true,
  designContent: true,
  author: { select: { name: true } },
} as const;

type FeedRow = {
  id: string;
  barbershopId: string;
  type: keyof typeof ENUM_TO_INPUT;
  title: string | null;
  content: string;
  imageUrl: string | null;
  videoUrl?: string | null;
  format?: string;
  _count?: { comments: number };
  likes: number;
  createdAt: Date;
  status: "DRAFT" | "SCHEDULED" | "PUBLISHED";
  scheduledFor: Date | null;
  publishedAt: Date | null;
  primaryMediaId: string | null;
  secondaryMediaId: string | null;
  postMode: "QUEUE" | "APPOINTMENTS" | "BOTH";
  ctaText: string | null;
  designContent?: unknown;
  author: { name: string } | null;
};

const ENUM_TO_INPUT = {
  HAIRCUT: "haircut",
  BEARD: "beard",
  ANNOUNCEMENT: "announcement",
} as const;

/** Converte a linha do banco para o formato consumido pelo front. */
function toResponse(post: FeedRow) {
  // A coluna legada tem precedência; `designContent` é o fallback quando ela
  // está vazia (leitura somente-leitura, nada é gravado de volta).
  const text = resolvePublicPostText(post);
  return {
    id: post.id,
    barbershopId: post.barbershopId,
    type: ENUM_TO_INPUT[post.type],
    title: text.title,
    content: post.content,
    imageUrl: post.imageUrl ?? undefined,
    videoUrl: post.videoUrl ?? undefined,
    format: (post.format ?? "SQUARE").toLowerCase(),
    commentsCount: post._count?.comments ?? 0,
    likes: post.likes,
    createdAt: post.createdAt.getTime(),
    authorName: post.author?.name ?? "Equipe",
    status: post.status.toLowerCase(),
    scheduledFor: post.scheduledFor ? post.scheduledFor.getTime() : undefined,
    publishedAt: post.publishedAt ? post.publishedAt.getTime() : undefined,
    primaryMediaId: post.primaryMediaId ?? undefined,
    secondaryMediaId: post.secondaryMediaId ?? undefined,
    postMode: post.postMode.toLowerCase(),
    ctaText: text.ctaText,
  };
}

/** Garante que o staff autenticado pode operar posts desta barbearia. */
function assertSameBarbershop(user: { role: string; barbershopId?: string }, barbershopId: string) {
  if (user.role === "MASTER_ADMIN") return;
  if (user.barbershopId !== barbershopId) {
    throw new AppError("Acesso negado: post não pertence ao seu salão", 403);
  }
}

export class FeedController {
  async list(request: FastifyRequest, reply: FastifyReply) {
    const { barbershopId } = listFeedQuerySchema.parse(request.query);
    if (!barbershopId) {
      throw new AppError("Informe o barbershopId para consultar o feed", 400);
    }

    const posts = await prisma.feedPost.findMany({
      where: publishedPostWhere(barbershopId),
      select: feedSelect,
      orderBy: { createdAt: "desc" },
    });

    return reply.status(200).send({ success: true, data: posts.map(toResponse) });
  }

  async create(request: FastifyRequest, reply: FastifyReply) {
    const user = request.user!;
    const body = createFeedPostSchema.parse(request.body);

    assertSameBarbershop(user, body.barbershopId);

    const art: PersistedPostImage | null = body.imageUrl
      ? await persistPostImage(body.barbershopId, body.imageUrl)
      : null;

    let post;
    try {
      post = await prisma.feedPost.create({
        data: {
          barbershopId: body.barbershopId,
          authorId: user.id,
          type: FEED_TYPE_MAP[body.type],
          title: body.title ?? null,
          content: body.content,
          imageUrl: art?.imageUrl ?? null,
          imageAssetName: art?.imageAssetName ?? null,
          videoUrl: body.videoUrl ?? null,
          // Posts criados pelo formulário antigo continuam públicos
          status: "PUBLISHED",
          publishedAt: new Date(),
        },
        select: feedSelect,
      });
    } catch (err) {
      // Compensação: arte subiu mas o post não foi gravado — remove o asset órfão.
      if (art?.imageAssetName) await deletePostImage(art.imageAssetName);
      throw err;
    }

    return reply.status(201).send({ success: true, data: toResponse(post) });
  }

  async update(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const body = updateFeedPostSchema.parse(request.body);
    const user = request.user;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, likes: true, status: true, imageUrl: true, imageAssetName: true },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);

    const onlyLikes =
      body.likes !== undefined &&
      body.type === undefined &&
      body.title === undefined &&
      body.content === undefined &&
      body.imageUrl === undefined &&
      body.videoUrl === undefined;

    // Curtir é público; edição de conteúdo exige staff da barbearia
    if (!onlyLikes) {
      if (!user) throw new AppError("Token ausente", 401);
      assertSameBarbershop(user, existing.barbershopId);
    }
    if (onlyLikes && existing.status !== "PUBLISHED") throw new AppError("Publicação não encontrada", 404);

    // Regra de imagem (Fase 1.5): data-URL vira asset em `posts-art`; null/
    // URL externa nova não controlam asset; reenvio da URL atual é idempotente.
    let art: PersistedPostImage | undefined;
    let dropPreviousAsset = false;
    const imagePatch: { imageUrl?: string | null; imageAssetName?: string | null } = {};
    if (body.imageUrl !== undefined) {
      if (typeof body.imageUrl === "string" && body.imageUrl.startsWith("data:")) {
        art = await persistPostImage(existing.barbershopId, body.imageUrl);
        imagePatch.imageUrl = art.imageUrl;
        imagePatch.imageAssetName = art.imageAssetName;
        dropPreviousAsset = existing.imageAssetName !== null && existing.imageAssetName !== art.imageAssetName;
      } else if (body.imageUrl !== existing.imageUrl) {
        imagePatch.imageUrl = body.imageUrl;
        imagePatch.imageAssetName = null;
        dropPreviousAsset = existing.imageAssetName !== null;
      }
    }

    let post;
    try {
      post = await prisma.feedPost.update({
        where: { id },
        data: {
          ...(body.type && { type: FEED_TYPE_MAP[body.type] }),
          ...(body.title !== undefined && { title: body.title ?? null }),
          ...(body.content !== undefined && { content: body.content }),
          ...imagePatch,
          ...(body.videoUrl !== undefined && { videoUrl: body.videoUrl ?? null }),
          // Curtidas: aceita apenas incremento de +1 por request (anti-abuso simples)
          ...(body.likes !== undefined && {
            likes: { increment: 1 },
          }),
        },
        select: feedSelect,
      });
    } catch (err) {
      // Compensação: arte subiu mas a gravação falhou — remove o asset novo
      // (o antigo continua referenciado pelo banco).
      if (art?.imageAssetName) await deletePostImage(art.imageAssetName);
      throw err;
    }

    // Asset anterior deixou de ser referenciado (removido ou substituído).
    // `imageAssetName` nulo (legado base64/URL externa) não destrói nada.
    if (dropPreviousAsset) await deletePostImage(existing.imageAssetName);

    return reply.status(200).send({ success: true, data: toResponse(post) });
  }

  async delete(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const user = request.user!;

    const existing = await prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, imageAssetName: true },
    });
    if (!existing) throw new AppError("Post não encontrado", 404);

    assertSameBarbershop(user, existing.barbershopId);

    await prisma.feedPost.delete({ where: { id } });
    // Limpeza best-effort do asset (nulo no legado base64 = no-op).
    if (existing.imageAssetName) await deletePostImage(existing.imageAssetName);

    return reply.status(200).send({ success: true, message: "Post removido com sucesso" });
  }
}
