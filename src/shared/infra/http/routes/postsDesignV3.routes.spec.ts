/// <reference types="vitest/globals" />
/**
 * Contrato HTTP do Design v3 sempre disponível.
 *
 * Matriz coberta aqui (nível HTTP, com as rotas reais):
 *  - catálogo, miniatura, preview, create e update       → 200/201;
 *  - promoção nos 5 kinds (preview/create/update)       → 200/201/200 com o campo preservado;
 *  - promoção inválida por kind                         → 400 sem renderer nem persistência;
 *  - entradas do modelo especial removido               → 400 pelo schema HTTP;
 *  - designOverrides.background por variante            → 200 válido / 400 malformado.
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
import { formatZodIssues, isZodError } from "@/shared/utils/zodValidation";
import { DESIGN_THUMBNAIL_MANIFEST } from "@/modules/posts/services/designThumbnails";
import { DESIGN_CATALOG } from "@/modules/posts/templates/_design/catalog";

const SHOP_ID = "11111111-1111-4111-8111-111111111111";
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
    // Mesmo contrato do handleAppError real: ZodError é entrada inválida
    // (400 com campos); AppError preserva status e code; o resto é 500.
    if (isZodError(error)) {
      reply.status(400).send({
        success: false,
        message: "Dados inválidos",
        errors: formatZodIssues(error),
      });
      return;
    }
    const validation = (error as {
      validation?: Array<{ instancePath?: string; message?: string; params?: Record<string, unknown> }>;
    }).validation;
    if (Array.isArray(validation)) {
      reply.status(400).send({
        success: false,
        message: "Dados inválidos",
        errors: validation.map((issue) => {
          const missing = issue.params?.missingProperty;
          return {
            field:
              issue.instancePath?.replace(/^\//, "") ||
              (typeof missing === "string" ? missing : "body"),
            message: issue.message ?? "Valor inválido",
          };
        }),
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
      url: `/api/posts/design-thumbnails/${THUMBNAIL_FILE}`,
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

/** Matriz dos 5 kinds de promoção — payload válido por variante. */
const validPromoCases: { label: string; promo: Record<string, unknown> }[] = [
  // `percent` traz `promoLabel` de propósito: era exatamente a combinação
  // que o AJV aparava (percent apagado) antes da correção do oneOf.
  { label: "percent", promo: { kind: "percent", percent: 20, promoLabel: "de desconto" } },
  { label: "money", promo: { kind: "money", amount: 30 } },
  { label: "from-to", promo: { kind: "from-to", from: 100, to: 80 } },
  { label: "free", promo: { kind: "free", promoLabel: "Cortes grátis" } },
  { label: "custom", promo: { kind: "custom", promoLabel: "Condição especial" } },
];

/** Cada kind sem o campo obrigatório da própria variante (ou com lixo) → 400. */
const invalidPromoCases: { label: string; promo: Record<string, unknown> }[] = [
  { label: "propriedade não suportada", promo: { kind: "percent", value: 20 } },
  { label: "percent sem percentual", promo: { kind: "percent" } },
  { label: "money sem amount", promo: { kind: "money" } },
  { label: "from-to sem to", promo: { kind: "from-to", from: 100 } },
  { label: "free sem promoLabel", promo: { kind: "free" } },
  { label: "custom sem promoLabel", promo: { kind: "custom" } },
];

describe("Design v3 — rotas sempre disponíveis (HTTP)", () => {
  it("catálogo, miniatura, preview, create e update respondem normalmente", async () => {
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

  it("a miniatura é pública e não exige o salão na URL", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/posts/design-thumbnails/${THUMBNAIL_FILE}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("image/jpeg");
  });
});

describe("Design v3 — catálogo público e gate de LAW_FIRM (HTTP)", () => {
  beforeEach(() => {
    mockBarbershopFindUnique.mockResolvedValue({
      businessSegment: "LAW_FIRM",
      name: "Advocacia Central",
      logoUrl: null,
      whatsapp: "11999990000",
    });
  });

  it("GET /api/posts/designs omite as famílias comerciais de LAW_FIRM", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/posts/designs?barbershopId=${SHOP_ID}`,
    });

    expect(response.statusCode).toBe(200);
    const payload = response.json();
    expect(payload.data.segment).toBe("LAW_FIRM");
    expect(payload.data.advertisingRestricted).toBe(true);
    expect(payload.data.designs).toHaveLength(8);

    const keys = payload.data.designs.map((design: { key: string }) => design.key);
    expect(keys).toContain("law-firm-editorial");
    expect(keys).not.toContain("law-firm-poster-promo");
    expect(keys).not.toContain("law-firm-vale-presente");
  });

  it("preview com promoção percentual válida responde 200 para LAW_FIRM", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      payload: {
        barbershopId: SHOP_ID,
        designKey: "law-firm-editorial",
        data: {
          businessName: "Advocacia Central",
          promo: { kind: "percent", percent: 20, promoLabel: "de desconto" },
        },
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      success: true,
      data: {
        imageUrl: "data:image/jpeg;base64,anBlZy1ieXRlcw==",
        warnings: [],
        suggestions: {},
        width: 540,
      },
    });
    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      advertisingRestricted?: boolean;
      data: { promo?: { kind: string; percent?: number; promoLabel?: string } };
    };
    expect(renderInput.advertisingRestricted).toBe(true);
    expect(renderInput.data.promo).toEqual({
      kind: "percent",
      percent: 20,
      promoLabel: "de desconto",
    });
  });

  it("preview de LAW_FIRM entrega o gate restrito ao renderer oficial", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      payload: {
        barbershopId: SHOP_ID,
        designKey: "law-firm-editorial",
        data: {
          businessName: "Advocacia Central",
          services: [{ name: "Consulta", price: 250 }],
          promo: { kind: "custom", promoLabel: "Condição especial" },
          validUntil: "Válido até 30/11",
        },
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(mockRenderDesign).toHaveBeenCalledTimes(1);
    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      segment: string;
      advertisingRestricted?: boolean;
      data: {
        services?: Array<{ name: string; price?: number | null }>;
        promo?: { kind: string; promoLabel?: string };
        validUntil?: string;
      };
    };
    expect(renderInput.segment).toBe("LAW_FIRM");
    expect(renderInput.advertisingRestricted).toBe(true);
    expect(renderInput.data.services?.[0]).toMatchObject({
      name: "Consulta",
      price: 250,
    });
    expect(renderInput.data.promo).toMatchObject({
      kind: "custom",
      promoLabel: "Condição especial",
    });
    expect(renderInput.data.validUntil).toBe("Válido até 30/11");
  });
});

describe("Promoção por kind — criação (POST /api/posts, HTTP)", () => {
  beforeEach(() => {
  });

  it.each(validPromoCases)(
    "POST /api/posts com designContent.promo ($label) responde 201 e persiste o campo",
    async ({ promo }) => {
      const response = await app.inject({
        method: "POST",
        url: "/api/posts",
        payload: {
          barbershopId: SHOP_ID,
          type: "announcement",
          designKey: DESIGN_KEY,
          designContent: { businessName: "Barbearia Central", promo },
        },
      });

      expect(response.statusCode, response.body).toBe(201);
      expect(mockRenderDesign).toHaveBeenCalledTimes(1);
      const createData = mockFeedPostCreate.mock.calls[0]?.[0] as {
        data: { designKey?: string; designContent: { promo?: Record<string, unknown> } | null };
      };
      expect(createData.data.designKey).toBe(DESIGN_KEY);
      expect(createData.data.designContent?.promo).toEqual(promo);
    },
  );

  it.each(invalidPromoCases)(
    "POST /api/posts com promoção inválida ($label) responde 400 sem persistir",
    async ({ promo }) => {
      const response = await app.inject({
        method: "POST",
        url: "/api/posts",
        payload: {
          barbershopId: SHOP_ID,
          type: "announcement",
          designKey: DESIGN_KEY,
          designContent: { promo },
        },
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({
        success: false,
        message: expect.stringContaining("Dados inválidos"),
      });
      expect(mockRenderDesign).not.toHaveBeenCalled();
      expect(mockFeedPostCreate).not.toHaveBeenCalled();
    },
  );
});

describe("Promoção por kind — atualização (PATCH /api/posts/:id, HTTP)", () => {
  beforeEach(() => {
  });

  it.each(validPromoCases)(
    "PATCH /api/posts/:id com designContent.promo ($label) responde 200 e persiste o campo",
    async ({ promo }) => {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/posts/${POST_ID}`,
        payload: {
          designKey: DESIGN_KEY,
          designContent: { businessName: "Barbearia Central", promo },
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(mockFeedPostUpdate).toHaveBeenCalledTimes(1);
      const updateData = mockFeedPostUpdate.mock.calls[0]?.[0] as {
        data: { designContent: { promo?: Record<string, unknown> } | null };
      };
      expect(updateData.data.designContent?.promo).toEqual(promo);
    },
  );

  it.each(invalidPromoCases)(
    "PATCH /api/posts/:id com promoção inválida ($label) responde 400 sem persistir",
    async ({ promo }) => {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/posts/${POST_ID}`,
        payload: { designKey: DESIGN_KEY, designContent: { promo } },
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({
        success: false,
        message: expect.stringContaining("Dados inválidos"),
      });
      // A rejeição acontece na borda (AJV), antes de qualquer leitura/gravação.
      expect(mockFeedPostFindUnique).not.toHaveBeenCalled();
      expect(mockFeedPostUpdate).not.toHaveBeenCalled();
      expect(mockRenderDesign).not.toHaveBeenCalled();
    },
  );
});

describe("entrada do modelo especial removido (HTTP)", () => {
  it("POST /api/posts rejeita priceSplit sem criar o post", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/posts",
      payload: {
        barbershopId: SHOP_ID,
        type: "announcement",
        priceSplit: { items: [{ name: "Corte", price: 45 }] },
      },
    });

    expect(response.statusCode).toBe(400);
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
  });

  it("POST /api/posts rejeita priceSplit aninhado em designOptions", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/posts",
      payload: {
        barbershopId: SHOP_ID,
        type: "announcement",
        designOptions: {
          focalX: 50,
          focalY: 50,
          priceSplit: { items: [{ name: "Corte", price: 45 }] },
        },
      },
    });

    expect(response.statusCode).toBe(400);
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
  });

  it.each(["templateKey", "paletteKey", "designOptions", "priceSplit"])(
    "POST /api/posts rejeita o campo legado %s com 400 explícito",
    async (field) => {
      const response = await app.inject({
        method: "POST",
        url: "/api/posts",
        payload: {
          barbershopId: SHOP_ID,
          type: "announcement",
          [field]: field === "priceSplit" ? { items: [] } : "agenda-aberta",
        },
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({
        success: false,
        message: expect.stringContaining(field),
      });
      expect(mockFeedPostCreate).not.toHaveBeenCalled();
      expect(mockRenderDesign).not.toHaveBeenCalled();
    },
  );

  it.each(["templateKey", "paletteKey", "designOptions", "priceSplit"])(
    "PATCH /api/posts/:id rejeita o campo legado %s com 400 explícito",
    async (field) => {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/posts/${POST_ID}`,
        payload: { [field]: field === "priceSplit" ? { items: [] } : "agenda-aberta" },
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({
        success: false,
        message: expect.stringContaining(field),
      });
      expect(mockFeedPostFindUnique).not.toHaveBeenCalled();
      expect(mockFeedPostUpdate).not.toHaveBeenCalled();
      expect(mockRenderDesign).not.toHaveBeenCalled();
    },
  );

  it.each([
    { method: "GET", url: "/api/posts/templates" },
    { method: "GET", url: "/api/posts/palettes" },
    { method: "GET", url: "/api/posts/templates/agenda-aberta/preview" },
    { method: "GET", url: "/api/posts/preview" },
    { method: "POST", url: "/api/posts/generate" },
  ])("a rota legada $method $url não existe mais", async ({ method, url }) => {
    const response = await app.inject({ method: method as "GET", url });

    expect(response.statusCode).toBe(404);
  });
});

describe("designOverrides.style — ainda não publicado", () => {
  beforeEach(() => {
  });

  it("preview rejeita style até o gate visual e não chama o renderer", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      payload: {
        barbershopId: SHOP_ID,
        designKey: "barbershop-editorial",
        overrides: { style: { palette: "dark" } },
      },
    });

    expect(response.statusCode, response.body).toBe(400);
    expect(response.json()).toMatchObject({
      success: false,
      message: expect.stringContaining("Dados inválidos"),
    });
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });
});

describe("designOverrides.background — oneOf por variante (HTTP)", () => {
  beforeEach(() => {
  });

  it.each([
    { label: "color", background: { kind: "color", color: "#000000" } },
    {
      label: "gradient",
      background: {
        kind: "gradient",
        stops: [
          { color: "#000000", at: 0 },
          { color: "#FFFFFF", at: 1 },
        ],
        angle: 0,
      },
    },
    {
      label: "photo",
      background: { kind: "photo", url: "https://cdn.agendai.example/fundo.jpg" },
    },
  ])("preview com background $label exato do frontend responde 200", async ({ background }) => {
    const response = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      payload: {
        barbershopId: SHOP_ID,
        designKey: "barbershop-editorial",
        overrides: { background },
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(mockRenderDesign).toHaveBeenCalledTimes(1);
    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      overrides?: { background?: Record<string, unknown> };
    };
    expect(renderInput.overrides?.background).toStrictEqual(background);
  });

  it.each([
    { label: "gradient sem stops", background: { kind: "gradient" } },
    { label: "color sem color", background: { kind: "color" } },
    { label: "photo sem url", background: { kind: "photo" } },
  ])("background $label responde 400 sem chamar o renderer", async ({ background }) => {
    const response = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      payload: {
        barbershopId: SHOP_ID,
        designKey: "barbershop-editorial",
        overrides: { background },
      },
    });

    expect(response.statusCode, response.body).toBe(400);
    expect(response.json()).toMatchObject({
      success: false,
      message: expect.stringContaining("Dados inválidos"),
    });
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "stops em color",
      background: {
        kind: "color",
        color: "#112233",
        stops: [
          { color: "#112233", at: 0 },
          { color: "#445566", at: 1 },
        ],
      },
    },
    {
      label: "url em gradient",
      background: {
        kind: "gradient",
        stops: [
          { color: "#112233", at: 0 },
          { color: "#445566", at: 1 },
        ],
        url: "https://example.com/foto.jpg",
      },
    },
    {
      label: "color em photo",
      background: {
        kind: "photo",
        url: "https://example.com/foto.jpg",
        color: "#112233",
      },
    },
  ])("background com chave estranha ($label) responde 400 em vez de ser aparado para 200", async ({ background }) => {
    const response = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      payload: {
        barbershopId: SHOP_ID,
        designKey: "barbershop-editorial",
        overrides: { background },
      },
    });

    // Antes da correção o AJV aparava a chave de outro tipo e o Zod recebia
    // um objeto "limpo" → 200 silencioso. Agora o payload chega intacto ao
    // Zod estrito, que rejeita a chave estranha.
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json()).toMatchObject({
      success: false,
      message: expect.stringContaining("Dados inválidos"),
    });
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });
});

describe("Design v3 — famílias do lote A não vazam como draft (HTTP)", () => {
  const DRAFT_KEYS = DESIGN_CATALOG.filter((design) => design.status === "draft").map(
    (design) => design.key,
  );
  const DRAFT_KEY = DRAFT_KEYS[0]!;
  const DRAFT_THUMBNAIL = DESIGN_THUMBNAIL_MANIFEST.thumbnails.find((entry) =>
    DRAFT_KEYS.includes(entry.designKey),
  )!;

  beforeEach(() => {
    mockBarbershopFindUnique.mockResolvedValue({
      businessSegment: "BARBERSHOP",
      name: "Central",
      logoUrl: null,
      whatsapp: "11999990000",
    });
  });

  it("o catálogo tem 92 chaves draft e nenhuma delas aparece em GET /designs", async () => {
    expect(DRAFT_KEYS).toHaveLength(92);
    expect(new Set(DRAFT_KEYS).size).toBe(92);

    const response = await app.inject({
      method: "GET",
      url: `/api/posts/designs?barbershopId=${SHOP_ID}`,
    });

    expect(response.statusCode).toBe(200);
    const payload = response.json();
    expect(payload.data.segment).toBe("BARBERSHOP");
    // 10 famílias legadas ativas; as 92 novas continuam fora do payload.
    expect(payload.data.designs).toHaveLength(10);
    const keys = payload.data.designs.map((design: { key: string }) => design.key);
    expect(keys.filter((key: string) => DRAFT_KEYS.includes(key))).toEqual([]);
    expect(keys).toContain(DESIGN_KEY);
  });

  it("preview com designKey draft responde 400 sem chamar o renderer", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      payload: { barbershopId: SHOP_ID, designKey: DRAFT_KEY },
    });

    expect(response.statusCode, response.body).toBe(400);
    expect(response.json()).toMatchObject({ success: false });
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it("preview com designKey draft e designVersion explícita responde 400 sem renderizar", async () => {
    const draftDesign = DESIGN_CATALOG.find((design) => design.key === DRAFT_KEY)!;
    const response = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      payload: {
        barbershopId: SHOP_ID,
        designKey: DRAFT_KEY,
        designVersion: draftDesign.version,
      },
    });

    expect(response.statusCode, response.body).toBe(400);
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it("create com designKey draft responde 400 sem persistir", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/posts",
      payload: { barbershopId: SHOP_ID, type: "announcement", designKey: DRAFT_KEY },
    });

    expect(response.statusCode, response.body).toBe(400);
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it("update com designKey draft responde 400 sem persistir", async () => {
    const response = await app.inject({
      method: "PATCH",
      url: `/api/posts/${POST_ID}`,
      payload: { designKey: DRAFT_KEY },
    });

    expect(response.statusCode, response.body).toBe(400);
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
    expect(mockRenderDesign).not.toHaveBeenCalled();
  });

  it("rota de miniatura não serve arquivo de design draft", async () => {
    expect(DRAFT_THUMBNAIL).toBeDefined();

    const response = await app.inject({
      method: "GET",
      url: `/api/posts/design-thumbnails/${DRAFT_THUMBNAIL.file}?barbershopId=${SHOP_ID}`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).not.toBe("image/jpeg");
  });
});
