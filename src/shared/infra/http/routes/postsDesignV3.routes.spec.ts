/// <reference types="vitest/globals" />
/**
 * Contrato HTTP de "feature desligada" (Design v3).
 *
 * A feature é global (`POST_DESIGN_V3`) e pode ser restrita por salão
 * (`POST_DESIGN_V3_BARBERSHOP_IDS`). Fora do rollout, o gerador inteiro é
 * invisível: TODAS as rotas de design respondem 404 (nunca 400/500), para
 * que o frontend diferencie "desligado" (404) de "falhou" (5xx/rede).
 *
 * Matriz coberta aqui (nível HTTP, com as rotas reais):
 *  - POST_DESIGN_V3=0                                   → 404 em tudo;
 *  - allowlist preenchida + salão fora                  → 404 em tudo;
 *  - salão dentro da allowlist                          → 200 (o gerador funciona).
 */
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";

const {
  mockBarbershopFindUnique,
  mockFeedPostCreate,
  mockFeedPostFindUnique,
  mockFeedPostUpdate,
  mockRenderDesign,
} = vi.hoisted(() => ({
  mockBarbershopFindUnique: vi.fn(),
  mockFeedPostCreate: vi.fn(),
  mockFeedPostFindUnique: vi.fn(),
  mockFeedPostUpdate: vi.fn(),
  mockRenderDesign: vi.fn(),
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    barbershop: { findUnique: (...a: unknown[]) => mockBarbershopFindUnique(...a) },
    service: { findMany: vi.fn().mockResolvedValue([]) },
    schedule: { findFirst: vi.fn().mockResolvedValue(null) },
    feedPost: {
      create: (...a: unknown[]) => mockFeedPostCreate(...a),
      findUnique: (...a: unknown[]) => mockFeedPostFindUnique(...a),
      update: (...a: unknown[]) => mockFeedPostUpdate(...a),
    },
    postMedia: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));

// Middlewares de autenticação/assinatura: aqui só o papel do usuário importa.
vi.mock("@/shared/infra/http/middlewares/authenticate", () => ({
  authenticate: async (request: { user?: unknown }) => {
    // O usuário do dono do salão de teste (literal: o factory do mock roda
    // antes das constantes do arquivo).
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

import { postsRoutes } from "./posts.routes";
import { AppError } from "@/shared/errors/AppError";
import { DESIGN_THUMBNAIL_MANIFEST } from "@/modules/posts/services/designThumbnails";

const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SHOP_ID = "22222222-2222-4222-8222-222222222222";
const POST_ID = "33333333-3333-4333-8333-333333333333";
const DESIGN_KEY = "barbershop-ouro-escuro";
const THUMBNAIL_FILE = DESIGN_THUMBNAIL_MANIFEST.thumbnails[0]!.file;

const fakeImage = {
  buffer: Buffer.from("jpeg-bytes"),
  mimeType: "image/jpeg",
  bytes: 9,
  timings: { photoMs: 0, vectorMs: 0, composeMs: 0, totalMs: 1 },
};

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  // Mesmo contrato do app real: AppError → statusCode + message.
  app.setErrorHandler((error: FastifyError, _request, reply) => {
    const statusCode = error.statusCode ?? 500;
    // Espelho do handleAppError real: AppError serializa message + code.
    const code = error instanceof AppError ? error.code : undefined;
    reply
      .status(statusCode)
      .send({ success: false, message: error.message, ...(code ? { code } : {}) });
  });
  await app.register(postsRoutes, { prefix: "/api" });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  vi.clearAllMocks();
  mockBarbershopFindUnique.mockResolvedValue({
    businessSegment: "BARBERSHOP",
    name: "Central",
    logoUrl: null,
    whatsapp: "11999990000",
  });
  mockRenderDesign.mockResolvedValue({ result: fakeImage, warnings: [], suggestions: {} });
  mockFeedPostCreate.mockResolvedValue({
    id: "post-1",
    barbershopId: SHOP_ID,
    type: "ANNOUNCEMENT",
    title: "T",
    content: "",
    imageUrl: "https://cdn/x.jpg",
    likes: 0,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    status: "DRAFT",
    scheduledFor: null,
    publishedAt: null,
    postMode: "BOTH",
    ctaText: null,
    templateKey: "agenda-aberta",
    format: "PORTRAIT",
    paletteKey: "brand",
    designOptions: null,
    designKey: DESIGN_KEY,
    designVersion: 1,
    designOverrides: null,
    designContent: null,
    primaryMediaId: null,
    secondaryMediaId: null,
    author: null,
  });
  mockFeedPostFindUnique.mockResolvedValue({
    id: POST_ID,
    barbershopId: SHOP_ID,
    status: "DRAFT",
    title: "T",
    ctaText: null,
    postMode: "BOTH",
    templateKey: "agenda-aberta",
    format: "PORTRAIT",
    paletteKey: "brand",
    designOptions: null,
    designKey: null,
    designVersion: null,
    designOverrides: null,
    designContent: null,
    primaryMediaId: null,
    secondaryMediaId: null,
    imageAssetName: null,
  });
  mockFeedPostUpdate.mockResolvedValue({
    id: POST_ID,
    barbershopId: SHOP_ID,
    type: "ANNOUNCEMENT",
    title: "T",
    content: "",
    imageUrl: "https://cdn/x.jpg",
    likes: 0,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    status: "DRAFT",
    scheduledFor: null,
    publishedAt: null,
    postMode: "BOTH",
    ctaText: null,
    templateKey: "agenda-aberta",
    format: "PORTRAIT",
    paletteKey: "brand",
    designOptions: null,
    designKey: DESIGN_KEY,
    designVersion: 1,
    designOverrides: null,
    designContent: null,
    primaryMediaId: null,
    secondaryMediaId: null,
    author: null,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** As 5 rotas de Design v3 + as duas operações de CRUD com campos de design. */
async function callDesignRoutes(shopId: string) {
  return {
    designs: await app.inject({
      method: "GET",
      url: `/api/posts/designs?barbershopId=${shopId}`,
    }),
    thumbnail: await app.inject({
      method: "GET",
      url: `/api/posts/design-thumbnails/${THUMBNAIL_FILE}?barbershopId=${shopId}`,
    }),
    preview: await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      payload: { barbershopId: shopId, designKey: DESIGN_KEY },
    }),
    create: await app.inject({
      method: "POST",
      url: "/api/posts",
      payload: { barbershopId: shopId, type: "announcement", designKey: DESIGN_KEY },
    }),
    update: await app.inject({
      method: "PATCH",
      url: `/api/posts/${POST_ID}`,
      payload: { designKey: DESIGN_KEY },
    }),
  };
}

function expectAllNotFound(responses: Awaited<ReturnType<typeof callDesignRoutes>>) {
  expect(responses.designs.statusCode).toBe(404);
  expect(responses.thumbnail.statusCode).toBe(404);
  expect(responses.preview.statusCode).toBe(404);
  expect(responses.create.statusCode).toBe(404);
  expect(responses.update.statusCode).toBe(404);
  // Código estável: o frontend distingue "feature desligada" de "não existe".
  expect(responses.designs.json().code).toBe("DESIGN_V3_DISABLED");
  expect(responses.preview.json().code).toBe("DESIGN_V3_DISABLED");
  expect(responses.create.json().code).toBe("DESIGN_V3_DISABLED");
}

describe("Design v3 — contrato de feature desligada (HTTP)", () => {
  it("POST_DESIGN_V3=0 responde 404 em todas as rotas de design", async () => {
    vi.stubEnv("POST_DESIGN_V3", "0");

    const responses = await callDesignRoutes(SHOP_ID);

    expectAllNotFound(responses);
    expect(mockRenderDesign).not.toHaveBeenCalled();
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
  });

  it("allowlist preenchida + salão fora responde 404 em todas as rotas", async () => {
    vi.stubEnv("POST_DESIGN_V3", "1");
    vi.stubEnv("POST_DESIGN_V3_BARBERSHOP_IDS", OTHER_SHOP_ID);

    const responses = await callDesignRoutes(SHOP_ID);

    expectAllNotFound(responses);
    expect(mockRenderDesign).not.toHaveBeenCalled();
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
  });

  it("salão dentro da allowlist usa o gerador normalmente (200)", async () => {
    vi.stubEnv("POST_DESIGN_V3", "1");
    vi.stubEnv("POST_DESIGN_V3_BARBERSHOP_IDS", `${SHOP_ID},${OTHER_SHOP_ID}`);

    const responses = await callDesignRoutes(SHOP_ID);

    expect(responses.designs.statusCode).toBe(200);
    expect(responses.designs.json().data.designs.length).toBeGreaterThan(0);
    expect(responses.thumbnail.statusCode).toBe(200);
    expect(responses.thumbnail.headers["content-type"]).toBe("image/jpeg");
    expect(responses.preview.statusCode).toBe(200);
    expect(responses.preview.json().data.imageUrl).toContain("data:image/jpeg;base64,");
    expect(responses.create.statusCode, responses.create.body).toBe(201);
    expect(responses.update.statusCode, responses.update.body).toBe(200);
  });

  it("miniatura sem salão em escopo é 404 quando a allowlist está preenchida", async () => {
    vi.stubEnv("POST_DESIGN_V3", "1");
    vi.stubEnv("POST_DESIGN_V3_BARBERSHOP_IDS", SHOP_ID);

    const response = await app.inject({
      method: "GET",
      url: `/api/posts/design-thumbnails/${THUMBNAIL_FILE}`,
    });

    expect(response.statusCode).toBe(404);
  });
});
