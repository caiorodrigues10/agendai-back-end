/// <reference types="vitest/globals" />
/**
 * Design v3 (POST_DESIGN_V3) — rotas e flag:
 *  - flag off: GET/POST /posts/designs* = 404 e create/update com campos de
 *    design = 404 (feature invisível, nunca 400/500);
 *  - allowlist preenchida + salão fora = 404 em todas as rotas de design;
 *  - flag on: catálogo do segmento lido no servidor + ETag, preview 540 com
 *    warnings[], create persiste designKey/designVersion/designOverrides.
 */
import type { FastifyRequest, FastifyReply } from "fastify";
import { createHash } from "node:crypto";

const mockBarbershopFindUnique = vi.fn();
const mockFeedPostCreate = vi.fn();
const mockFeedPostFindUnique = vi.fn();
const mockFeedPostUpdate = vi.fn();

const { mockLoggerWarn } = vi.hoisted(() => ({ mockLoggerWarn: vi.fn() }));
const { mockLoadSecureExternalImage } = vi.hoisted(() => ({ mockLoadSecureExternalImage: vi.fn() }));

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

vi.mock("../services/postBroadcastService", () => ({ broadcastPostToClients: vi.fn().mockResolvedValue(5) }));
vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: () => ({ set: vi.fn().mockResolvedValue("OK"), del: vi.fn() }),
}));
vi.mock("../services/postImageService", () => ({
  buildPostSvg: vi.fn().mockReturnValue("<svg></svg>"),
  renderPostSvgToPng: vi.fn().mockResolvedValue(Buffer.from("png")),
  pngToDataUrl: vi.fn().mockReturnValue("data:image/png;base64,aWNv"),
}));
vi.mock("../services/postImageStorageService", () => ({
  persistPostImage: vi.fn().mockResolvedValue({ imageUrl: "https://cdn/x.jpg", imageAssetName: "x.jpg" }),
  deletePostImage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/shared/utils/logger", () => ({
  getModuleLogger: () => ({
    info: vi.fn(),
    warn: (...a: unknown[]) => mockLoggerWarn(...a),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));
vi.mock("@/shared/services/secureImageLoader", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/services/secureImageLoader")>();
  return {
    ...actual,
    loadSecureExternalImage: (...a: unknown[]) => mockLoadSecureExternalImage(...a),
  };
});
vi.mock("@/modules/barbershops/utils/shopEvolutionInstance", () => ({
  whatsAppNotConnectedError: () => Object.assign(new Error("wa"), { statusCode: 409 }),
}));

// Pipeline de design: devolve arte fake + warnings (o render real está no
// renderDesign.e2e.spec.ts — aqui só importa qual caminho o controller escolhe).
const mockRenderDesign = vi.fn();
const mockBuildDesignSpec = vi.fn();
vi.mock("../templates/_design/renderDesign", () => ({
  renderDesign: (...a: unknown[]) => mockRenderDesign(...a),
  buildDesignSpec: (...a: unknown[]) => mockBuildDesignSpec(...a),
}));

const mockRenderPostSpec = vi.fn();
vi.mock("@/shared/infra/worker/postRenderPool", () => ({
  renderPostSpec: (...a: unknown[]) => mockRenderPostSpec(...a),
  renderSvgToPng: vi.fn().mockResolvedValue(Buffer.from("png")),
}));

import { PostsController } from "./PostsController";
import { DESIGN_THUMBNAIL_MANIFEST } from "../services/designThumbnails";
import { SecureImageError } from "@/shared/services/secureImageLoader";

const BARBERSHOP_ID = "11111111-1111-4111-8111-111111111111";
const DESIGN_KEY = "barbershop-ouro-escuro";

function fakeUser() {
  return { id: "user-1", role: "OWNER", barbershopId: BARBERSHOP_ID };
}

function fakeReply() {
  const reply = {
    status: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    header: vi.fn().mockReturnThis(),
  };
  return reply as unknown as FastifyReply & { status: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn>; header: ReturnType<typeof vi.fn> };
}

function sentPayload(reply: ReturnType<typeof fakeReply>) {
  return reply.send.mock.calls[reply.send.mock.calls.length - 1]?.[0];
}

const fakeImage = { buffer: Buffer.from("jpeg-bytes"), mimeType: "image/jpeg", bytes: 9, timings: { photoMs: 0, vectorMs: 0, composeMs: 0, totalMs: 1 } };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("POST_DESIGN_V3", "0");
  mockBarbershopFindUnique.mockResolvedValue({ businessSegment: "BARBERSHOP", name: "Central", logoUrl: null, whatsapp: "11999990000" });
  mockLoadSecureExternalImage.mockResolvedValue({
    buffer: Buffer.from("jpeg-bytes"),
    mimeType: "image/jpeg",
    width: 10,
    height: 10,
  });
  mockRenderDesign.mockResolvedValue({ result: fakeImage, warnings: [{ code: "contrast-text", message: "ajustada" }], suggestions: {} });
  mockRenderPostSpec.mockResolvedValue(fakeImage);
  mockFeedPostCreate.mockResolvedValue({
    id: "post-1", barbershopId: BARBERSHOP_ID, type: "ANNOUNCEMENT", title: "T", content: "",
    imageUrl: null, likes: 0, createdAt: new Date(), status: "DRAFT", scheduledFor: null,
    publishedAt: null, postMode: "BOTH", ctaText: null, templateKey: "agenda-aberta",
    format: "PORTRAIT", paletteKey: "brand", designOptions: null,
    designKey: DESIGN_KEY, designVersion: 1, designOverrides: null, designContent: null,
    primaryMediaId: null, secondaryMediaId: null, author: null,
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("POST_DESIGN_V3 desligada (flag off)", () => {
  it("GET /posts/designs, miniatura e POST /posts/designs/preview respondem 404", async () => {
    const controller = new PostsController();
    await expect(
      controller.designs({ query: { barbershopId: BARBERSHOP_ID }, user: fakeUser(), headers: {} } as unknown as FastifyRequest, fakeReply())
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      controller.designThumbnail(
        {
          params: { file: DESIGN_THUMBNAIL_MANIFEST.thumbnails[0]!.file },
          query: { barbershopId: BARBERSHOP_ID },
          headers: {},
        } as unknown as FastifyRequest,
        fakeReply(),
      )
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      controller.designPreview({ body: { barbershopId: BARBERSHOP_ID, designKey: DESIGN_KEY }, user: fakeUser() } as unknown as FastifyRequest, fakeReply())
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it("create/update com campos de design é recusado com 404 (feature invisível)", async () => {
    const controller = new PostsController();
    await expect(
      controller.create(
        { body: { barbershopId: BARBERSHOP_ID, type: "announcement", designKey: DESIGN_KEY }, user: fakeUser() } as unknown as FastifyRequest,
        fakeReply()
      )
    ).rejects.toMatchObject({
      statusCode: 404,
      message: "Rota não encontrada",
      code: "DESIGN_V3_DISABLED",
    });
    expect(mockFeedPostCreate).not.toHaveBeenCalled();

    mockFeedPostFindUnique.mockResolvedValue({
      id: "post-1", barbershopId: BARBERSHOP_ID, status: "DRAFT", title: "T", ctaText: null,
      postMode: "BOTH", templateKey: "agenda-aberta", format: "PORTRAIT", paletteKey: "brand",
      designOptions: null, designKey: null, designVersion: null, designOverrides: null,
      designContent: null, primaryMediaId: null, secondaryMediaId: null, imageAssetName: null,
    });
    await expect(
      controller.update(
        {
          params: { id: "33333333-3333-4333-8333-333333333333" },
          body: { designKey: DESIGN_KEY },
          user: fakeUser(),
        } as unknown as FastifyRequest,
        fakeReply(),
      )
    ).rejects.toMatchObject({
      statusCode: 404,
      message: "Rota não encontrada",
      code: "DESIGN_V3_DISABLED",
    });
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
  });
});

describe("POST_DESIGN_V3 com allowlist (rollout por salão)", () => {
  const OUTSIDE_SHOP_ID = "22222222-2222-4222-8222-222222222222";

  beforeEach(() => {
    vi.stubEnv("POST_DESIGN_V3", "1");
    vi.stubEnv("POST_DESIGN_V3_BARBERSHOP_IDS", OUTSIDE_SHOP_ID);
  });

  it("salão fora da allowlist recebe 404 em todas as rotas de design", async () => {
    const controller = new PostsController();
    await expect(
      controller.designs({ query: { barbershopId: BARBERSHOP_ID }, user: fakeUser(), headers: {} } as unknown as FastifyRequest, fakeReply())
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      controller.designThumbnail(
        {
          params: { file: DESIGN_THUMBNAIL_MANIFEST.thumbnails[0]!.file },
          query: { barbershopId: BARBERSHOP_ID },
          headers: {},
        } as unknown as FastifyRequest,
        fakeReply(),
      )
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      controller.designPreview({ body: { barbershopId: BARBERSHOP_ID, designKey: DESIGN_KEY }, user: fakeUser() } as unknown as FastifyRequest, fakeReply())
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      controller.create(
        { body: { barbershopId: BARBERSHOP_ID, type: "announcement", designKey: DESIGN_KEY }, user: fakeUser() } as unknown as FastifyRequest,
        fakeReply()
      )
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(mockRenderDesign).not.toHaveBeenCalled();
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
  });

  it("salão dentro da allowlist usa o gerador normalmente", async () => {
    vi.stubEnv("POST_DESIGN_V3_BARBERSHOP_IDS", `${OUTSIDE_SHOP_ID},${BARBERSHOP_ID}`);
    const reply = fakeReply();
    await new PostsController().designs(
      { query: { barbershopId: BARBERSHOP_ID }, user: fakeUser(), headers: {} } as unknown as FastifyRequest,
      reply,
    );
    expect(sentPayload(reply).data.designs.length).toBeGreaterThan(0);
  });
});

describe("POST_DESIGN_V3 ligada (flag on)", () => {
  beforeEach(() => vi.stubEnv("POST_DESIGN_V3", "1"));

  it("GET /posts/designs devolve o catálogo do segmento do salão + ETag", async () => {
    const reply = fakeReply();
    await new PostsController().designs(
      { query: { barbershopId: BARBERSHOP_ID }, user: fakeUser(), headers: {} } as unknown as FastifyRequest,
      reply
    );
    const payload = sentPayload(reply);
    expect(payload.data.segment).toBe("BARBERSHOP");
    expect(payload.data.designs.length).toBe(10);
    expect(payload.data.designs.map((d: { key: string }) => d.key)).toEqual(
      expect.arrayContaining([
        DESIGN_KEY,
        "barbershop-editorial",
        "barbershop-neon-vidro",
      ])
    );
    // O segmento NÃO vem do cliente — só o barbershopId.
    expect(payload.data.designs[0]).not.toHaveProperty("segments");
    const etagCall = reply.header.mock.calls.find((c: unknown[]) => c[0] === "ETag");
    const etag = etagCall?.[1] as string;
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);

    // Revalidate: mesmo ETag → 304.
    const reply304 = fakeReply();
    await new PostsController().designs(
      { query: { barbershopId: BARBERSHOP_ID }, user: fakeUser(), headers: { "if-none-match": etag } } as unknown as FastifyRequest,
      reply304
    );
    expect(reply304.status).toHaveBeenCalledWith(304);
  });

  it("GET /posts/designs de outro salão (barbershopId alheio) é 403", async () => {
    await expect(
      new PostsController().designs(
        { query: { barbershopId: "22222222-2222-4222-8222-222222222222" }, user: fakeUser(), headers: {} } as unknown as FastifyRequest,
        fakeReply()
      )
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("ETag do catálogo é do payload já com thumbnailUrl escopado por salão", async () => {
    const SECOND_SHOP_ID = "22222222-2222-4222-8222-222222222222";
    vi.stubEnv("POST_DESIGN_V3_BARBERSHOP_IDS", `${BARBERSHOP_ID},${SECOND_SHOP_ID}`);
    const userOf = (barbershopId: string) =>
      ({ id: `user-${barbershopId}`, role: "OWNER", barbershopId }) as unknown as FastifyRequest["user"];

    // Salão A: catálogo + ETag.
    const replyA = fakeReply();
    await new PostsController().designs(
      { query: { barbershopId: BARBERSHOP_ID }, user: userOf(BARBERSHOP_ID), headers: {} } as unknown as FastifyRequest,
      replyA
    );
    const payloadA = sentPayload(replyA);
    const thumbA = payloadA.data.designs[0].thumbnailUrl as string;
    expect(thumbA).toContain(`?barbershopId=${BARBERSHOP_ID}`);
    const etagA = (replyA.header.mock.calls.find((c: unknown[]) => c[0] === "ETag")?.[1] ?? "") as string;
    // O ETag é o hash do payload servido (com o salão no thumbnailUrl).
    expect(etagA).toBe(
      `"${createHash("sha256").update(JSON.stringify(payloadA.data.designs)).digest("hex").slice(0, 32)}"`
    );

    // Salão B, mesmo segmento: mesmo catálogo, escopo diferente.
    const replyB = fakeReply();
    await new PostsController().designs(
      { query: { barbershopId: SECOND_SHOP_ID }, user: userOf(SECOND_SHOP_ID), headers: {} } as unknown as FastifyRequest,
      replyB
    );
    const payloadB = sentPayload(replyB);
    const thumbB = payloadB.data.designs[0].thumbnailUrl as string;
    expect(thumbB).toContain(`?barbershopId=${SECOND_SHOP_ID}`);
    const etagB = (replyB.header.mock.calls.find((c: unknown[]) => c[0] === "ETag")?.[1] ?? "") as string;
    expect(etagB).toMatch(/^"[0-9a-f]{32}"$/);
    expect(etagB).not.toBe(etagA);

    // If-None-Match do salão A não pode dar 304 para o salão B.
    const replyBRevalidate = fakeReply();
    await new PostsController().designs(
      {
        query: { barbershopId: SECOND_SHOP_ID },
        user: userOf(SECOND_SHOP_ID),
        headers: { "if-none-match": etagA },
      } as unknown as FastifyRequest,
      replyBRevalidate
    );
    expect(replyBRevalidate.status).not.toHaveBeenCalledWith(304);
    expect(replyBRevalidate.status).toHaveBeenCalledWith(200);
  });

  it("POST /posts/designs/preview devolve imageUrl 540 + warnings[]", async () => {
    const reply = fakeReply();
    await new PostsController().designPreview(
      {
        body: { barbershopId: BARBERSHOP_ID, designKey: DESIGN_KEY, format: "portrait" },
        user: fakeUser(),
      } as unknown as FastifyRequest,
      reply
    );
    const payload = sentPayload(reply);
    expect(payload.data.imageUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(payload.data.warnings).toEqual([{ code: "contrast-text", message: "ajustada" }]);
    expect(payload.data.width).toBe(540);
    expect(mockRenderDesign).toHaveBeenCalledWith(
      expect.objectContaining({ designKey: DESIGN_KEY, segment: "BARBERSHOP", preview: true, format: "portrait" })
    );
  });

  it("preview de body não-strict (chave desconhecida) é 400 do Zod", async () => {
    await expect(
      new PostsController().designPreview(
        { body: { barbershopId: BARBERSHOP_ID, designKey: DESIGN_KEY, extra: 1 }, user: fakeUser() } as unknown as FastifyRequest,
        fakeReply()
      )
    ).rejects.toThrow();
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it("create com designKey persiste designKey/designVersion/designOverrides", async () => {
    const reply = fakeReply();
    await new PostsController().create(
      {
        body: {
          barbershopId: BARBERSHOP_ID,
          type: "announcement",
          designKey: DESIGN_KEY,
          designVersion: 1,
          designOverrides: { colors: { accent: "#FFAA00" } },
          designContent: {
            businessName: "Barbearia Central",
            headline: "Corte e barba com estilo",
          },
        },
        user: fakeUser(),
      } as unknown as FastifyRequest,
      reply
    );
    const data = mockFeedPostCreate.mock.calls[0][0].data;
    expect(data.designKey).toBe(DESIGN_KEY);
    expect(data.designVersion).toBe(1);
    expect(data.designOverrides).toEqual({ colors: { accent: "#FFAA00" } });
    expect(data.designContent).toEqual({
      businessName: "Barbearia Central",
      headline: "Corte e barba com estilo",
    });
    // Arte veio do pipeline de design, não do SVG legado.
    expect(mockRenderDesign).toHaveBeenCalled();
    expect(mockRenderPostSpec).not.toHaveBeenCalled();
    expect(sentPayload(reply).data.designKey).toBe(DESIGN_KEY);
  });

  it("create normaliza título e CTA explícitos como conteúdo do dono", async () => {
    await new PostsController().create(
      {
        body: {
          barbershopId: BARBERSHOP_ID,
          type: "announcement",
          designKey: DESIGN_KEY,
          title: "Mensagem do dono",
          ctaText: "Fale conosco",
        },
        user: fakeUser(),
      } as unknown as FastifyRequest,
      fakeReply()
    );

    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      data: { headline?: string; cta?: string };
    };
    expect(renderInput.data).toMatchObject({
      headline: "Mensagem do dono",
      cta: "Fale conosco",
    });
    const persisted = mockFeedPostCreate.mock.calls[0][0].data;
    expect(persisted.designContent).toEqual({
      headline: "Mensagem do dono",
      cta: "Fale conosco",
    });
  });

  it("create com conteúdo de design sem designKey é 400", async () => {
    await expect(
      new PostsController().create(
        {
          body: {
            barbershopId: BARBERSHOP_ID,
            type: "announcement",
            designContent: { headline: "Só com owner data" },
          },
          user: fakeUser(),
        } as unknown as FastifyRequest,
        fakeReply()
      )
    ).rejects.toMatchObject({
      statusCode: 400,
      message: "designKey é obrigatório para usar dados de design",
    });
    expect(mockRenderDesign).not.toHaveBeenCalled();
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
  });

  it("update com estilo de design sem chave efetiva é 400", async () => {
    mockFeedPostFindUnique.mockResolvedValue({
      id: "post-1", barbershopId: BARBERSHOP_ID, status: "DRAFT", title: "T", ctaText: null,
      postMode: "BOTH", templateKey: "agenda-aberta", format: "PORTRAIT", paletteKey: "brand",
      designOptions: null, designKey: null, designVersion: null, designOverrides: null,
      designContent: null, primaryMediaId: null, secondaryMediaId: null, imageAssetName: null,
    });
    await expect(
      new PostsController().update(
        {
          params: { id: "33333333-3333-4333-8333-333333333333" },
          body: { designOverrides: { textScale: 1.1 } },
          user: fakeUser(),
        } as unknown as FastifyRequest,
        fakeReply()
      )
    ).rejects.toMatchObject({
      statusCode: 400,
      message: "designKey é obrigatório para usar dados de design",
    });
    expect(mockRenderDesign).not.toHaveBeenCalled();
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
  });

  it("LAW_FIRM recebe apenas as famílias informativas do catálogo", async () => {
    mockBarbershopFindUnique.mockResolvedValue({
      businessSegment: "LAW_FIRM",
      name: "Advocacia Central",
      logoUrl: null,
      whatsapp: "11999990000",
    });
    const reply = fakeReply();
    await new PostsController().designs(
      { query: { barbershopId: BARBERSHOP_ID }, user: fakeUser(), headers: {} } as unknown as FastifyRequest,
      reply
    );
    const payload = sentPayload(reply);
    expect(payload.data.segment).toBe("LAW_FIRM");
    expect(payload.data.designs).toHaveLength(8);
    expect(payload.data.designs.map((design: { layoutId: string }) => design.layoutId)).not.toContain(
      "poster-promo"
    );
    expect(payload.data.designs.map((design: { layoutId: string }) => design.layoutId)).not.toContain(
      "vale-presente"
    );
  });

  it("LAW_FIRM minimiza preço, promoção e validade antes de persistir e renderizar", async () => {
    mockBarbershopFindUnique.mockResolvedValue({
      businessSegment: "LAW_FIRM",
      name: "Advocacia Central",
      logoUrl: null,
      whatsapp: "11999990000",
    });

    await new PostsController().create(
      {
        body: {
          barbershopId: BARBERSHOP_ID,
          type: "announcement",
          designKey: "law-firm-ouro-escuro",
          designContent: {
            businessName: "Advocacia Central",
            services: [{ name: "Consulta", price: 250 }],
            promo: { kind: "percent", percent: 20 },
            validUntil: "Válido até 30/11",
          },
        },
        user: fakeUser(),
      } as unknown as FastifyRequest,
      fakeReply(),
    );

    const persisted = mockFeedPostCreate.mock.calls[0][0].data.designContent;
    expect(persisted).toEqual({
      businessName: "Advocacia Central",
      services: [{ name: "Consulta" }],
    });
    expect(JSON.stringify(persisted)).not.toContain("250");
    expect(JSON.stringify(persisted)).not.toContain("percent");
    expect(JSON.stringify(persisted)).not.toContain("validUntil");

    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      data: { services?: Array<{ price?: number }>; promo?: unknown; validUntil?: string };
      advertisingRestricted?: boolean;
    };
    expect(renderInput.advertisingRestricted).toBe(true);
    expect(renderInput.data.services).toEqual([{ name: "Consulta" }]);
    expect(renderInput.data).not.toHaveProperty("promo");
    expect(renderInput.data).not.toHaveProperty("validUntil");
  });

  it("recusa preview de família comercial em LAW_FIRM", async () => {
    mockBarbershopFindUnique.mockResolvedValue({
      businessSegment: "LAW_FIRM",
      name: "Advocacia Central",
      logoUrl: null,
      whatsapp: "11999990000",
    });
    await expect(
      new PostsController().designPreview(
        {
          body: { barbershopId: BARBERSHOP_ID, designKey: "law-firm-poster-promo" },
          user: fakeUser(),
        } as unknown as FastifyRequest,
        fakeReply()
      )
    ).rejects.toMatchObject({
      statusCode: 400,
      message: "Design não disponível para publicidade neste segmento",
    });
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it("recusa design de outro segmento no preview", async () => {
    mockBarbershopFindUnique.mockResolvedValue({
      businessSegment: "HAIR_SALON",
      name: "Cabeleireiro Central",
      logoUrl: null,
      whatsapp: "11999990000",
    });
    await expect(
      new PostsController().designPreview(
        { body: { barbershopId: BARBERSHOP_ID, designKey: DESIGN_KEY }, user: fakeUser() } as unknown as FastifyRequest,
        fakeReply()
      )
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it("create com designKey inexistente é 400 (nunca chega no render)", async () => {
    await expect(
      new PostsController().create(
        { body: { barbershopId: BARBERSHOP_ID, type: "announcement", designKey: "nao-existe" }, user: fakeUser() } as unknown as FastifyRequest,
        fakeReply()
      )
    ).rejects.toMatchObject({ statusCode: 400, message: "Design não encontrado no catálogo" });
    expect(mockRenderDesign).not.toHaveBeenCalled();
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
  });

  it("miniatura estática responde com cache immutable e ETag do hash", async () => {
    const entry = DESIGN_THUMBNAIL_MANIFEST.thumbnails[0]!;
    const reply = fakeReply();
    await new PostsController().designThumbnail(
      { params: { file: entry.file }, query: { barbershopId: BARBERSHOP_ID }, headers: {} } as unknown as FastifyRequest,
      reply
    );
    const headers = new Map(
      reply.header.mock.calls.map((call: unknown[]) => [String(call[0]), String(call[1])])
    );
    expect(headers.get("Content-Type")).toBe("image/jpeg");
    expect(headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(headers.get("ETag")).toBe(`"${entry.sha256}"`);
  });

  it("miniatura estática responde 304 para o mesmo ETag", async () => {
    const entry = DESIGN_THUMBNAIL_MANIFEST.thumbnails[0]!;
    const reply = fakeReply();
    await new PostsController().designThumbnail(
      {
        params: { file: entry.file },
        query: { barbershopId: BARBERSHOP_ID },
        headers: { "if-none-match": `"${entry.sha256}"` },
      } as unknown as FastifyRequest,
      reply
    );
    expect(reply.status).toHaveBeenCalledWith(304);
    const headers = new Map(
      reply.header.mock.calls.map((call: unknown[]) => [String(call[0]), String(call[1])])
    );
    expect(headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(headers.get("ETag")).toBe(`"${entry.sha256}"`);
  });

  it("update sem campos de design não toca nas colunas de design", async () => {
    mockFeedPostFindUnique.mockResolvedValue({
      id: "post-1", barbershopId: BARBERSHOP_ID, status: "DRAFT", title: "T", ctaText: null,
      postMode: "BOTH", templateKey: "agenda-aberta", format: "PORTRAIT", paletteKey: "brand",
      designOptions: null, designKey: null, designVersion: null, designOverrides: null,
      primaryMediaId: null, secondaryMediaId: null, imageAssetName: null,
    });
    mockFeedPostUpdate.mockResolvedValue({
      id: "post-1", barbershopId: BARBERSHOP_ID, type: "ANNOUNCEMENT", title: "Novo", content: "",
      imageUrl: null, likes: 0, createdAt: new Date(), status: "DRAFT", scheduledFor: null,
      publishedAt: null, postMode: "BOTH", ctaText: null, templateKey: "agenda-aberta",
      format: "PORTRAIT", paletteKey: "brand", designOptions: null,
      designKey: null, designVersion: null, designOverrides: null,
      primaryMediaId: null, secondaryMediaId: null, author: null,
    });
    const reply = fakeReply();
    await new PostsController().update(
      { params: { id: "33333333-3333-4333-8333-333333333333" }, body: { title: "Novo" }, user: fakeUser() } as unknown as FastifyRequest,
      reply
    );
    const data = mockFeedPostUpdate.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("designKey");
    expect(data).not.toHaveProperty("designOverrides");
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it("update troca de design usando a mesma versão no render e na persistência", async () => {
    mockFeedPostFindUnique.mockResolvedValue({
      id: "post-1", barbershopId: BARBERSHOP_ID, status: "DRAFT", title: "T", ctaText: null,
      postMode: "BOTH", templateKey: "agenda-aberta", format: "PORTRAIT", paletteKey: "brand",
      designOptions: null, designKey: DESIGN_KEY, designVersion: 1, designOverrides: null,
      designContent: { headline: "Antigo" }, primaryMediaId: null, secondaryMediaId: null,
      imageAssetName: null,
    });
    mockFeedPostUpdate.mockResolvedValue({
      id: "post-1", barbershopId: BARBERSHOP_ID, type: "ANNOUNCEMENT", title: "T", content: "",
      imageUrl: null, likes: 0, createdAt: new Date(), status: "DRAFT", scheduledFor: null,
      publishedAt: null, postMode: "BOTH", ctaText: null, templateKey: "agenda-aberta",
      format: "PORTRAIT", paletteKey: "brand", designOptions: null,
      designKey: "barbershop-editorial", designVersion: 1, designOverrides: null,
      designContent: { headline: "Novo" }, primaryMediaId: null, secondaryMediaId: null, author: null,
    });

    await new PostsController().update(
      {
        params: { id: "33333333-3333-4333-8333-333333333333" },
        body: {
          designKey: "barbershop-editorial",
          designContent: { headline: "Novo" },
        },
        user: fakeUser(),
      } as unknown as FastifyRequest,
      fakeReply()
    );

    expect(mockRenderDesign).toHaveBeenCalledWith(
      expect.objectContaining({
        designKey: "barbershop-editorial",
        designVersion: 1,
      })
    );
    const data = mockFeedPostUpdate.mock.calls[0][0].data;
    expect(data.designKey).toBe("barbershop-editorial");
    expect(data.designVersion).toBe(1);
  });

  it("update não injeta título ou CTA legados default na arte", async () => {
    mockFeedPostFindUnique.mockResolvedValue({
      id: "post-1", barbershopId: BARBERSHOP_ID, status: "DRAFT",
      title: "Vem pra cá hoje!", ctaText: "Fila ou agenda",
      postMode: "BOTH", templateKey: "agenda-aberta", format: "PORTRAIT", paletteKey: "brand",
      designOptions: null, designKey: DESIGN_KEY, designVersion: 1, designOverrides: null,
      designContent: null, primaryMediaId: null, secondaryMediaId: null,
      imageAssetName: null,
    });
    mockFeedPostUpdate.mockResolvedValue({
      id: "post-1", barbershopId: BARBERSHOP_ID, type: "ANNOUNCEMENT", title: "Vem pra cá hoje!", content: "",
      imageUrl: null, likes: 0, createdAt: new Date(), status: "DRAFT", scheduledFor: null,
      publishedAt: null, postMode: "BOTH", ctaText: "Fila ou agenda", templateKey: "agenda-aberta",
      format: "SQUARE", paletteKey: "brand", designOptions: null,
      designKey: DESIGN_KEY, designVersion: 1, designOverrides: null, designContent: null,
      primaryMediaId: null, secondaryMediaId: null, author: null,
    });

    await new PostsController().update(
      {
        params: { id: "33333333-3333-4333-8333-333333333333" },
        body: { format: "square" },
        user: fakeUser(),
      } as unknown as FastifyRequest,
      fakeReply()
    );

    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      data: { headline?: string; cta?: string };
    };
    expect(renderInput.data.headline).toBeUndefined();
    expect(renderInput.data.cta).toBeUndefined();
    const persisted = mockFeedPostUpdate.mock.calls[0][0].data;
    expect(persisted).not.toHaveProperty("designContent");
  });

  it("update sem designKey revalida o design já salvo contra o segmento atual", async () => {
    mockFeedPostFindUnique.mockResolvedValue({
      id: "post-1", barbershopId: BARBERSHOP_ID, status: "DRAFT", title: "T", ctaText: null,
      postMode: "BOTH", templateKey: "agenda-aberta", format: "PORTRAIT", paletteKey: "brand",
      designOptions: null, designKey: DESIGN_KEY, designVersion: 1, designOverrides: null,
      designContent: null, primaryMediaId: null, secondaryMediaId: null, imageAssetName: null,
    });
    mockBarbershopFindUnique.mockResolvedValue({
      businessSegment: "HAIR_SALON",
      name: "Outro segmento",
      logoUrl: null,
      whatsapp: "11999990000",
    });

    await expect(
      new PostsController().update(
        {
          params: { id: "33333333-3333-4333-8333-333333333333" },
          body: { content: "Texto sem mudança visual" },
          user: fakeUser(),
        } as unknown as FastifyRequest,
        fakeReply()
      )
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(mockRenderDesign).not.toHaveBeenCalled();
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
  });
});

describe("logo do salão fora da allowlist", () => {
  beforeEach(() => vi.stubEnv("POST_DESIGN_V3", "1"));

  it("renderiza sem logo, não falha o post e loga só o host bloqueado", async () => {
    const blockedLogo = "https://blocked.example/private/logo.png";
    mockBarbershopFindUnique.mockResolvedValue({
      businessSegment: "BARBERSHOP",
      name: "Central",
      logoUrl: blockedLogo,
      whatsapp: "11999990000",
    });
    mockLoadSecureExternalImage.mockRejectedValue(
      new SecureImageError(
        "Host de imagem não permitido: blocked.example",
        "host-not-allowed",
      ),
    );

    const reply = fakeReply();
    await new PostsController().create(
      {
        body: {
          barbershopId: BARBERSHOP_ID,
          type: "announcement",
          designKey: DESIGN_KEY,
        },
        user: fakeUser(),
      } as unknown as FastifyRequest,
      reply,
    );

    // A logo bloqueada não derruba o post: ele é criado e a arte é renderizada.
    expect(mockFeedPostCreate).toHaveBeenCalledTimes(1);
    expect(mockRenderDesign).toHaveBeenCalledTimes(1);
    expect(sentPayload(reply).data.designKey).toBe(DESIGN_KEY);

    // O render recebe a logo nula (o layout degrada para o monograma) —
    // nunca a URL externa.
    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      data: { logoUrl?: string | null };
    };
    expect(renderInput.data.logoUrl).toBeFalsy();

    // Log estruturado: host + motivo, sem a URL completa.
    expect(mockLoggerWarn).toHaveBeenCalled();
    const [payload] = mockLoggerWarn.mock.calls[0] as [Record<string, unknown>, string];
    expect(payload).toMatchObject({
      barbershopId: BARBERSHOP_ID,
      source: "barbershop-logo",
      host: "blocked.example",
      reason: "host-not-allowed",
    });
    expect(JSON.stringify(payload)).not.toContain(blockedLogo);
    expect(JSON.stringify(payload)).not.toContain("/private/");
  });

  it("falha de carga (não só host bloqueado) também degrada para monograma", async () => {
    mockBarbershopFindUnique.mockResolvedValue({
      businessSegment: "BARBERSHOP",
      name: "Central",
      logoUrl: "https://res.cloudinary.com/demo/logo.png",
      whatsapp: "11999990000",
    });
    mockLoadSecureExternalImage.mockRejectedValue(
      new SecureImageError("Falha HTTP ao carregar a imagem", "http-error"),
    );

    await new PostsController().designPreview(
      {
        body: { barbershopId: BARBERSHOP_ID, designKey: DESIGN_KEY },
        user: fakeUser(),
      } as unknown as FastifyRequest,
      fakeReply(),
    );

    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      data: { logoUrl?: string | null };
    };
    expect(renderInput.data.logoUrl).toBeFalsy();
    const [payload] = mockLoggerWarn.mock.calls[0] as [Record<string, unknown>, string];
    expect(payload).toMatchObject({
      host: "res.cloudinary.com",
      reason: "http-error",
    });
  });
});
