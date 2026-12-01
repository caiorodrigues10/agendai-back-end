/// <reference types="vitest/globals" />
/**
 * Feature flag do módulo de Posts (`POSTS_ENABLED`).
 *
 * Matriz coberta aqui (nível HTTP, com as rotas reais):
 *  - flag DESLIGADA → TODAS as rotas `/api/posts*` respondem 404 no
 *    `onRequest`, sem tocar banco, renderizador, storage ou fila;
 *  - flag DESLIGADA → leitura PÚBLICA (feed, stories, gallery, tagged)
 *    responde 200 com lista VAZIA (o contrato público é "lista"; 404
 *    quebraria a página do salão e clientes antigos);
 *  - flag LIGADA → o módulo funciona como antes (comportamento atual).
 */
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";

const {
  mockBarbershopFindUnique,
  mockFeedPostCreate,
  mockFeedPostFindMany,
  mockFeedPostFindUnique,
  mockFeedPostUpdate,
  mockRenderDesign,
  mockFeedList,
  mockSocialStories,
  mockSocialGallery,
  mockSocialTagged,
  mockSocialPost,
} = vi.hoisted(() => ({
  mockBarbershopFindUnique: vi.fn(),
  mockFeedPostCreate: vi.fn(),
  mockFeedPostFindMany: vi.fn(),
  mockFeedPostFindUnique: vi.fn(),
  mockFeedPostUpdate: vi.fn(),
  mockRenderDesign: vi.fn(),
  mockFeedList: vi.fn(),
  mockSocialStories: vi.fn(),
  mockSocialGallery: vi.fn(),
  mockSocialTagged: vi.fn(),
  mockSocialPost: vi.fn(),
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    barbershop: { findUnique: (...a: unknown[]) => mockBarbershopFindUnique(...a) },
    service: { findMany: vi.fn().mockResolvedValue([]) },
    schedule: { findFirst: vi.fn().mockResolvedValue(null) },
    feedPost: {
      create: (...a: unknown[]) => mockFeedPostCreate(...a),
      findMany: (...a: unknown[]) => mockFeedPostFindMany(...a),
      findUnique: (...a: unknown[]) => mockFeedPostFindUnique(...a),
      update: (...a: unknown[]) => mockFeedPostUpdate(...a),
      count: vi.fn().mockResolvedValue(0),
    },
    postMedia: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));

// Middlewares de autenticação/assinatura: aqui só o papel do usuário importa.
vi.mock("@/shared/infra/http/middlewares/authenticate", () => ({
  authenticate: async (request: { user?: unknown }) => {
    request.user = {
      id: "user-1",
      role: "OWNER",
      barbershopId: "11111111-1111-4111-8111-111111111111",
    };
  },
}));
vi.mock("@/shared/infra/http/middlewares/authorize", () => ({
  authorize: () => async () => {},
}));
vi.mock("@/shared/infra/http/middlewares/checkSubscription", () => ({
  checkSubscription: async () => {},
}));
vi.mock("@/shared/infra/http/middlewares/setRlsContext", () => ({
  setRlsContext: async () => {},
}));
vi.mock("@/shared/infra/http/middlewares/authenticateOptional", () => ({
  authenticateOptional: async () => {},
}));
vi.mock("@/shared/infra/http/middlewares/authenticateClient", () => ({
  authenticateClient: async () => {},
}));

vi.mock("@/modules/posts/services/postBroadcastService", () => ({
  broadcastPostToClients: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: () => ({ set: vi.fn().mockResolvedValue("OK"), del: vi.fn() }),
}));
vi.mock("@/modules/posts/services/postImageStorageService", () => ({
  persistPostImage: vi.fn().mockResolvedValue({ imageUrl: "https://cdn/x.jpg", imageAssetName: "x.jpg" }),
  deletePostImage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/modules/posts/templates/_design/renderDesign", () => ({
  renderDesign: (...a: unknown[]) => mockRenderDesign(...a),
  buildDesignSpec: vi.fn(),
}));
vi.mock("@/modules/feed/controllers/FeedController", () => ({
  FeedController: class {
    list = (...a: unknown[]) => mockFeedList(...a);
    create = (...a: unknown[]) => mockFeedCreate(...a);
    delete = (...a: unknown[]) => mockFeedDelete(...a);
    update = (...a: unknown[]) => mockFeedUpdate(...a);
  },
}));
vi.mock("@/modules/feed/useCases/uploadVideo", () => ({
  UploadVideoController: class {
    upload = (...a: unknown[]) => mockUploadVideo(...a);
  },
}));
vi.mock("@/modules/feed/social/socialController", () => ({
  SocialController: class {
    post = (...a: unknown[]) => mockSocialPost(...a);
    stories = (...a: unknown[]) => mockSocialStories(...a);
    gallery = (...a: unknown[]) => mockSocialGallery(...a);
    comments = (...a: unknown[]) => mockSocialComments(...a);
    comment = (...a: unknown[]) => mockSocialComment(...a);
    deleteComment = (...a: unknown[]) => mockSocialDeleteComment(...a);
    tagged = (...a: unknown[]) => mockSocialTagged(...a);
    requestTag = (...a: unknown[]) => mockSocialRequestTag(...a);
    moderateTag = (...a: unknown[]) => mockSocialModerateTag(...a);
  },
}));

import { postsRoutes } from "./posts.routes";
import { feedRoutes } from "./feed.routes";
import { AppError } from "@/shared/errors/AppError";
import { formatZodIssues, isZodError } from "@/shared/utils/zodValidation";

const mockFeedCreate = vi.fn();
const mockFeedDelete = vi.fn();
const mockFeedUpdate = vi.fn();
const mockUploadVideo = vi.fn();
const mockSocialComments = vi.fn();
const mockSocialComment = vi.fn();
const mockSocialDeleteComment = vi.fn();
const mockSocialRequestTag = vi.fn();
const mockSocialModerateTag = vi.fn();

const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const POST_ID = "33333333-3333-4333-8333-333333333333";

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (isZodError(error)) {
      reply.status(400).send({
        success: false,
        message: "Dados inválidos",
        errors: formatZodIssues(error),
      });
      return;
    }
    const validation = (error as {
      validation?: Array<{ instancePath?: string; message?: string }>;
    }).validation;
    if (Array.isArray(validation)) {
      reply.status(400).send({
        success: false,
        message: "Dados inválidos",
        errors: validation.map((issue) => ({
          field: issue.instancePath?.replace(/^\//, "") || "body",
          message: issue.message ?? "Valor inválido",
        })),
      });
      return;
    }
    const statusCode = error.statusCode ?? 500;
    const code = error instanceof AppError ? error.code : undefined;
    reply
      .status(statusCode)
      .send({ success: false, message: error.message, ...(code ? { code } : {}) });
  });
  await app.register(postsRoutes, { prefix: "/api" });
  await app.register(feedRoutes, { prefix: "/api" });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  vi.clearAllMocks();
  mockFeedList.mockResolvedValue({ data: [{ id: POST_ID }] });
  mockSocialStories.mockResolvedValue({ data: [{ id: POST_ID }] });
  mockSocialGallery.mockResolvedValue({ data: [{ id: POST_ID }] });
  mockSocialTagged.mockResolvedValue({ data: [{ id: POST_ID }] });
  mockSocialPost.mockResolvedValue({ data: { id: POST_ID } });
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env.POSTS_ENABLED = "true";
});

describe("POSTS_ENABLED=false — módulo de Posts desligado", () => {
  beforeEach(() => {
    process.env.POSTS_ENABLED = "false";
  });

  it.each([
    { method: "GET", url: `/api/posts?barbershopId=${SHOP_ID}` },
    { method: "POST", url: "/api/posts" },
    { method: "PATCH", url: `/api/posts/${POST_ID}` },
    { method: "DELETE", url: `/api/posts/${POST_ID}` },
    { method: "POST", url: `/api/posts/${POST_ID}/publish` },
    { method: "POST", url: `/api/posts/${POST_ID}/schedule` },
    { method: "POST", url: `/api/posts/${POST_ID}/cancel-schedule` },
    { method: "POST", url: `/api/posts/${POST_ID}/whatsapp` },
    { method: "GET", url: `/api/posts/${POST_ID}/whatsapp-audience` },
    { method: "GET", url: "/api/posts/scheduled" },
    { method: "GET", url: "/api/posts/config" },
    { method: "PUT", url: "/api/posts/config" },
    { method: "GET", url: "/api/posts/designs?barbershopId=" + SHOP_ID },
    { method: "GET", url: "/api/posts/design-sources?barbershopId=" + SHOP_ID },
    { method: "POST", url: "/api/posts/designs/preview" },
    { method: "GET", url: "/api/posts/media" },
    { method: "POST", url: `/api/posts/media/${SHOP_ID}` },
    { method: "PATCH", url: "/api/posts/media/44444444-4444-4444-8444-444444444444" },
    { method: "DELETE", url: "/api/posts/media/44444444-4444-4444-8444-444444444444" },
  ])("$method $url responde 404", async ({ method, url }) => {
    const response = await app.inject({ method: method as "GET", url });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({
      success: false,
      code: "POSTS_DISABLED",
    });
  });

  it("a miniatura de design também responde 404 (nada é exposto)", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/posts/design-thumbnails/" + "a".repeat(64) + ".jpg",
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: "POSTS_DISABLED" });
  });

  it("não toca banco, renderizador, storage nem fila de broadcast", async () => {
    await app.inject({ method: "POST", url: "/api/posts" });
    await app.inject({ method: "POST", url: "/api/posts/designs/preview" });
    await app.inject({ method: "POST", url: `/api/posts/${POST_ID}/whatsapp` });

    expect(mockFeedPostCreate).not.toHaveBeenCalled();
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
    expect(mockBarbershopFindUnique).not.toHaveBeenCalled();
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it("leitura pública do feed responde 200 com lista vazia", async () => {
    const response = await app.inject({ method: "GET", url: "/api/feed" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ success: true, data: [] });
    expect(mockFeedList).not.toHaveBeenCalled();
  });

  it.each([
    { url: `/api/salons/${SHOP_ID}/stories` },
    { url: `/api/salons/${SHOP_ID}/gallery` },
    { url: `/api/salons/${SHOP_ID}/tagged` },
  ])("leitura pública $url responde 200 com lista vazia", async ({ url }) => {
    const response = await app.inject({ method: "GET", url });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ success: true, data: [] });
  });

  it("post público por id responde 404 (o post não existe para fora)", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/salons/${SHOP_ID}/posts/${POST_ID}`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: "POSTS_DISABLED" });
    expect(mockSocialPost).not.toHaveBeenCalled();
  });

  it("comentários de post respondem 404", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/salons/${SHOP_ID}/posts/${POST_ID}/comments`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: "POSTS_DISABLED" });
  });

  it("escrita no feed social responde 404 (sem criar post)", async () => {
    const response = await app.inject({
      method: "POST",
      url: `/api/salons/${SHOP_ID}/posts/${POST_ID}/comments`,
      payload: { content: "oi" },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: "POSTS_DISABLED" });
  });
});

describe("POSTS_ENABLED=true — módulo de Posts ligado", () => {
  beforeEach(() => {
    process.env.POSTS_ENABLED = "true";
  });

  it("a listagem de posts responde 200 (comportamento atual)", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);

    const response = await app.inject({
      method: "GET",
      url: `/api/posts?barbershopId=${SHOP_ID}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ success: true });
  });

  it("a leitura pública do feed responde 200 com os posts", async () => {
    const response = await app.inject({ method: "GET", url: "/api/feed" });

    expect(response.statusCode).toBe(200);
    expect(mockFeedList).toHaveBeenCalled();
  });

  it("as stories respondem 200 com os stories", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/salons/${SHOP_ID}/stories`,
    });

    expect(response.statusCode).toBe(200);
    expect(mockSocialStories).toHaveBeenCalled();
  });

  it("o post público por id responde 200", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/salons/${SHOP_ID}/posts/${POST_ID}`,
    });

    expect(response.statusCode).toBe(200);
    expect(mockSocialPost).toHaveBeenCalled();
  });
});
