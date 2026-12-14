/// <reference types="vitest/globals" />

// --- Mock prisma ---
const mockFeedPostFindMany = vi.fn();
const mockFeedPostUpdateMany = vi.fn();
const mockFeedPostCreate = vi.fn();
const mockBarbershopFindMany = vi.fn();
const mockScheduleFindFirst = vi.fn();
const mockServiceFindMany = vi.fn();
const mockBarbershopUpdate = vi.fn();
const { mockRenderDesign } = vi.hoisted(() => ({ mockRenderDesign: vi.fn() }));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    feedPost: {
      findMany: (...a: unknown[]) => mockFeedPostFindMany(...a),
      updateMany: (...a: unknown[]) => mockFeedPostUpdateMany(...a),
      create: (...a: unknown[]) => mockFeedPostCreate(...a),
    },
    barbershop: {
      findMany: (...a: unknown[]) => mockBarbershopFindMany(...a),
      update: (...a: unknown[]) => mockBarbershopUpdate(...a),
    },
    schedule: {
      findFirst: (...a: unknown[]) => mockScheduleFindFirst(...a),
    },
    service: {
      findMany: (...a: unknown[]) => mockServiceFindMany(...a),
    },
  },
}));

// --- Mock do motor Design v3 ---
vi.mock("@/modules/posts/templates/_design/renderDesign", () => ({
  renderDesign: (...args: unknown[]) => mockRenderDesign(...args),
}));

// --- Mock postImageStorageService (Fase 1.5: arte em posts-art) ---
const mockPersistPostImage = vi.fn();
const mockDeletePostImage = vi.fn();
vi.mock("@/modules/posts/services/postImageStorageService", () => ({
  persistPostImage: (...a: unknown[]) => mockPersistPostImage(...a),
  deletePostImage: (...a: unknown[]) => mockDeletePostImage(...a),
}));

// --- Mock distributed lock ---
let lockHeld = true;
const mockWithCronLock = vi.fn(async (...args: unknown[]) => {
  const fn = args[2] as (ctx: { isLockHeld: () => boolean }) => Promise<void>;
  return fn({ isLockHeld: () => lockHeld });
});

vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: vi.fn(() => ({})),
}));

vi.mock("@/shared/infra/redis/cronLock", () => ({
  withCronLock: (...args: unknown[]) => mockWithCronLock(...args),
  spDateKey: vi.fn(() => "2026-08-28"),
  spMinuteKey: vi.fn(() => "2026-08-28-09-00"),
  spSlotKey: vi.fn(() => "2026-08-28-09-00"),
}));

const BARBERSHOP_ID = "00000000-0000-0000-0000-000000000001";
const POST_ID_1 = "00000000-0000-0000-0000-000000000002";
const POST_ID_2 = "00000000-0000-0000-0000-000000000003";

describe("runPostPublisherTick (via schedulePostPublisher)", () => {
  const log = {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  };

  let handler: () => Promise<void>;

  beforeEach(async () => {
    vi.clearAllMocks();
    lockHeld = true;
    mockPersistPostImage.mockImplementation(async () => ({
      imageUrl: "https://res.cloudinary.com/test/image/upload/posts-art/auto.png",
      imageAssetName: "posts-art/auto",
    }));
    mockDeletePostImage.mockResolvedValue(undefined);
    mockRenderDesign.mockResolvedValue({
      result: {
        buffer: Buffer.from("jpeg"),
        mimeType: "image/jpeg",
        bytes: 4,
        timings: { photoMs: 1, vectorMs: 1, composeMs: 1, totalMs: 3 },
      },
      warnings: [],
      suggestions: {},
    });

    // Mock node-cron to capture the handler
    vi.doMock("node-cron", () => ({
      default: {
        schedule: vi.fn((_expr: string, cb: () => Promise<void>, _opts: unknown) => {
          handler = cb;
        }),
      },
    }));

    // Default: no scheduled posts, no shops with autoPost
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([]);

    // Import after mocks are set up — triggers schedulePostPublisher
    const mod = await import("./postPublisher.cron");
    mod.schedulePostPublisher(log);
  });

  it("scheduled posts are published atomically (updateMany with SCHEDULED guard)", async () => {
    mockFeedPostFindMany.mockResolvedValue([
      {
        id: POST_ID_1,
        barbershopId: BARBERSHOP_ID,
        title: "Promo de sexta",
        ctaText: "Garanta seu lugar",
      },
    ]);
    mockFeedPostUpdateMany.mockResolvedValue({ count: 1 });

    await handler();

    expect(mockFeedPostUpdateMany).toHaveBeenCalledWith({
      where: { id: POST_ID_1, status: "SCHEDULED" },
      data: expect.objectContaining({ status: "PUBLISHED" }),
    });

    // WhatsApp NUNCA é disparado pelo cron — envio é ação explícita.
    expect(log.info).toHaveBeenCalledWith(
      { count: 1 },
      "Posts agendados publicados pelo cron"
    );
  });

  it("post whose status changed between find and update is skipped (updateMany count=0)", async () => {
    mockFeedPostFindMany.mockResolvedValue([
      { id: POST_ID_1, barbershopId: BARBERSHOP_ID, title: "X", ctaText: null },
      { id: POST_ID_2, barbershopId: BARBERSHOP_ID, title: "Y", ctaText: null },
    ]);
    // First: race condition — someone published it already.
    mockFeedPostUpdateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });

    await handler();

    expect(mockFeedPostUpdateMany).toHaveBeenCalledTimes(2);
    expect(log.error).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      { count: 1 },
      "Posts agendados publicados pelo cron"
    );
  });

  it("publica o auto-post no primeiro tick depois de uma abertura fora do múltiplo de 5", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: true,
      openTime: "09:02",
      closeTime: "19:00",
    });
    mockServiceFindMany.mockResolvedValue([]);
    mockFeedPostCreate.mockResolvedValue({ id: "00000000-0000-0000-0000-000000000099" });
    mockBarbershopUpdate.mockResolvedValue({});

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-28T12:05:00Z")); // 09:05 BRT
    await handler();

    expect(mockFeedPostCreate).toHaveBeenCalledTimes(1);
    expect(mockBarbershopUpdate).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("publica o auto-post de expediente noturno no primeiro tick da abertura", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: true,
      openTime: "22:00",
      closeTime: "01:00",
    });
    mockServiceFindMany.mockResolvedValue([]);
    mockFeedPostCreate.mockResolvedValue({ id: "00000000-0000-0000-0000-000000000099" });
    mockBarbershopUpdate.mockResolvedValue({});

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T01:05:00Z")); // 22:05 BRT
    await handler();

    expect(mockFeedPostCreate).toHaveBeenCalledTimes(1);
    expect(mockBarbershopUpdate).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("auto-post is created as PUBLISHED without broadcast", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);

    // Schedule: open today at 09:00
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: true,
      openTime: "09:00",
      closeTime: "19:00",
    });
    mockServiceFindMany.mockResolvedValue([
      { name: "Corte", price: 45, icon: "scissors" },
      { name: "Barba", price: 35, icon: "scissors" },
    ]);

    const fakeNow = new Date("2026-08-28T12:00:00Z"); // 09:00 BRT
    vi.useFakeTimers();
    vi.setSystemTime(fakeNow);

    mockFeedPostCreate.mockResolvedValue({ id: "00000000-0000-0000-0000-000000000099" });
    mockBarbershopUpdate.mockResolvedValue({});

    await handler();

    expect(mockRenderDesign).toHaveBeenCalledWith(
      expect.objectContaining({
        designKey: "barbershop-ouro-escuro",
        designVersion: 1,
        segment: "BARBERSHOP",
        format: "portrait",
      }),
    );
    expect(mockPersistPostImage).toHaveBeenCalledTimes(1);
    expect(mockFeedPostCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        barbershopId: BARBERSHOP_ID,
        status: "PUBLISHED",
        imageUrl: "https://res.cloudinary.com/test/image/upload/posts-art/auto.png",
        imageAssetName: "posts-art/auto",
        designKey: "barbershop-ouro-escuro",
        designVersion: 1,
        title: "Hoje abrimos às 09:00.",
        ctaText: null,
        designContent: expect.objectContaining({
          headline: "Hoje abrimos às 09:00.",
        }),
      }),
    });
    // O auto-post é factual: sem CTA, promoção, validade ou preço inventados.
    const persistedContent = mockFeedPostCreate.mock.calls[0]?.[0].data.designContent;
    expect(persistedContent).not.toHaveProperty("cta");
    expect(persistedContent).not.toHaveProperty("promo");
    expect(persistedContent).not.toHaveProperty("validUntil");
    expect(mockBarbershopUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { autoPostLastDate: expect.any(Date) },
      })
    );

    vi.useRealTimers();
  });

  it("auto-post publica os serviços ativos do cadastro com nome e preço reais", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: true,
      openTime: "09:00",
      closeTime: "19:00",
    });
    // O mock devolve os serviços já na ordem do banco (nome ascendente).
    mockServiceFindMany.mockResolvedValue([
      { name: "Barba", price: 35, icon: "scissors" },
      { name: "Corte", price: 45, icon: "scissors" },
      { name: "Platinado", price: 120, icon: "sparkles" },
    ]);
    mockFeedPostCreate.mockResolvedValue({ id: "00000000-0000-0000-0000-000000000099" });
    mockBarbershopUpdate.mockResolvedValue({});

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-28T12:00:00Z"));
    await handler();

    // A consulta usa a ordem do cadastro (nome ascendente) e o teto do
    // designContent (8 serviços).
    expect(mockServiceFindMany).toHaveBeenCalledWith({
      where: { barbershopId: BARBERSHOP_ID, active: true },
      select: { name: true, price: true, icon: true },
      orderBy: { name: "asc" },
      take: 8,
    });

    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      data: { services?: Array<{ name: string; price?: number; icon?: string }> };
    };
    expect(renderInput.data.services).toEqual([
      { name: "Barba", price: 35, icon: "scissors" },
      { name: "Corte", price: 45, icon: "scissors" },
      { name: "Platinado", price: 120, icon: "sparkles" },
    ]);

    const persisted = mockFeedPostCreate.mock.calls[0]?.[0].data.designContent;
    expect(persisted.services).toEqual([
      { name: "Barba", price: 35, icon: "scissors" },
      { name: "Corte", price: 45, icon: "scissors" },
      { name: "Platinado", price: 120, icon: "sparkles" },
    ]);
    // Nenhum texto comercial inventado.
    expect(persisted).not.toHaveProperty("cta");
    expect(persisted).not.toHaveProperty("promo");
    expect(persisted).not.toHaveProperty("validUntil");
    vi.useRealTimers();
  });

  it("auto-post sem serviços ativos sai só com a headline (sem bloco de serviços)", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: true,
      openTime: "09:00",
      closeTime: "19:00",
    });
    mockServiceFindMany.mockResolvedValue([]);
    mockFeedPostCreate.mockResolvedValue({ id: "00000000-0000-0000-0000-000000000099" });
    mockBarbershopUpdate.mockResolvedValue({});

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-28T12:00:00Z"));
    await handler();

    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(renderInput.data.services).toBeUndefined();
    const persisted = mockFeedPostCreate.mock.calls[0]?.[0].data.designContent;
    expect(persisted.services).toBeUndefined();
    expect(persisted.headline).toBe("Hoje abrimos às 09:00.");
    vi.useRealTimers();
  });

  it("serviço sem preço aparece sem preço (nunca 'R$ 0')", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: true,
      openTime: "09:00",
      closeTime: "19:00",
    });
    mockServiceFindMany.mockResolvedValue([
      { name: "Avaliação", price: null, icon: null },
      { name: "Consulta", price: 0, icon: null },
      { name: "Corte", price: 45, icon: null },
    ]);
    mockFeedPostCreate.mockResolvedValue({ id: "00000000-0000-0000-0000-000000000099" });
    mockBarbershopUpdate.mockResolvedValue({});

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-28T12:00:00Z"));
    await handler();

    const persisted = mockFeedPostCreate.mock.calls[0]?.[0].data.designContent;
    expect(persisted.services).toEqual([
      { name: "Avaliação" },
      { name: "Consulta" },
      { name: "Corte", price: 45 },
    ]);
    // Nenhum "R$ 0" nem "sob consulta" no conteúdo persistido.
    expect(JSON.stringify(persisted)).not.toContain("R$ 0");
    expect(JSON.stringify(persisted)).not.toContain("sob consulta");
    vi.useRealTimers();
  });

  it("não gera auto-post depois do horário de fechamento", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: true,
      openTime: "09:00",
      closeTime: "19:00",
    });
    mockServiceFindMany.mockResolvedValue([{ name: "Corte", price: 45, icon: null }]);

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-28T23:05:00Z")); // 20:05 BRT
    await handler();

    expect(mockRenderDesign).not.toHaveBeenCalled();
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
    expect(mockBarbershopUpdate).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("não gera auto-post quando o salão está fechado no dia", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: false,
      openTime: "09:00",
      closeTime: "19:00",
    });
    mockServiceFindMany.mockResolvedValue([{ name: "Corte", price: 45, icon: null }]);

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-28T12:00:00Z"));
    await handler();

    expect(mockRenderDesign).not.toHaveBeenCalled();
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
    expect(mockBarbershopUpdate).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("não gera auto-post quando o salão não tem horário cadastrado no dia", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue(null);
    mockServiceFindMany.mockResolvedValue([{ name: "Corte", price: 45, icon: null }]);

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-28T12:00:00Z"));
    await handler();

    expect(mockRenderDesign).not.toHaveBeenCalled();
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
    expect(mockBarbershopUpdate).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("auto-post de segmento restrito mantém só os nomes dos serviços (sem preço, promoção, validade nem CTA)", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Advocacia Central",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "LAW_FIRM",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: true,
      openTime: "09:00",
      closeTime: "19:00",
    });
    mockServiceFindMany.mockResolvedValue([
      { name: "Cível", price: 180, icon: "scale" },
      { name: "Consulta", price: 250, icon: "gavel" },
    ]);
    mockFeedPostCreate.mockResolvedValue({ id: "00000000-0000-0000-0000-000000000099" });
    mockBarbershopUpdate.mockResolvedValue({});

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-28T12:00:00Z"));
    await handler();

    const renderInput = mockRenderDesign.mock.calls[0]?.[0] as {
      advertisingRestricted?: boolean;
      data: Record<string, unknown>;
    };
    expect(renderInput.advertisingRestricted).toBe(true);
    // Só os nomes (e o ícone real do cadastro) — sem preço.
    expect(renderInput.data.services).toEqual([
      { name: "Cível", icon: "scale" },
      { name: "Consulta", icon: "gavel" },
    ]);
    expect(renderInput.data.cta).toBeUndefined();
    expect(renderInput.data.promo).toBeUndefined();
    expect(renderInput.data.validUntil).toBeUndefined();
    const persisted = mockFeedPostCreate.mock.calls[0]?.[0].data.designContent;
    expect(persisted.services).toEqual([
      { name: "Cível", icon: "scale" },
      { name: "Consulta", icon: "gavel" },
    ]);
    expect(persisted.cta).toBeUndefined();
    expect(persisted.promo).toBeUndefined();
    expect(persisted.validUntil).toBeUndefined();
    expect(JSON.stringify(persisted)).not.toContain("250");
    expect(JSON.stringify(persisted)).not.toContain("180");
    vi.useRealTimers();
  });

  it("skips the auto-post when the art upload fails — never falls back to base64", async () => {
    mockFeedPostFindMany.mockResolvedValue([]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: true,
      openTime: "09:00",
      closeTime: "19:00",
    });
    mockServiceFindMany.mockResolvedValue([{ name: "Corte", price: 45 }]);

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-28T12:00:00Z")); // 09:00 BRT
    mockPersistPostImage.mockRejectedValue(new Error("cloudinary down"));

    await handler();

    expect(mockFeedPostCreate).not.toHaveBeenCalled();
    // autoPostLastDate não avança → o próximo tick tenta de novo.
    expect(mockBarbershopUpdate).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalled();

    vi.useRealTimers();
  });

  it("a thrown error inside a post publish does not abort other posts", async () => {
    mockFeedPostFindMany.mockResolvedValue([
      { id: POST_ID_1, barbershopId: BARBERSHOP_ID, title: "P1", ctaText: null },
      { id: POST_ID_2, barbershopId: BARBERSHOP_ID, title: "P2", ctaText: null },
    ]);

    mockFeedPostUpdateMany
      .mockRejectedValueOnce(new Error("db timeout"))
      .mockResolvedValueOnce({ count: 1 });

    await handler();

    expect(mockFeedPostUpdateMany).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledWith(
      { err: expect.any(Error), postId: POST_ID_1 },
      "Falha ao publicar post agendado"
    );
    // Second post published successfully, no broadcast fired.
    expect(log.info).toHaveBeenCalledWith(
      { count: 1 },
      "Posts agendados publicados pelo cron"
    );
  });

  it("roda o tick dentro de withCronLock com jobName estável e scheduledKey de minuto", async () => {
    await handler();

    expect(mockWithCronLock).toHaveBeenCalledTimes(1);
    const [, options] = mockWithCronLock.mock.calls[0];
    expect(options).toEqual({
      jobName: "post-publisher",
      scheduledKey: "2026-08-28-09-00",
    });
  });

  it("perda do lock interrompe publicação e auto-post", async () => {
    lockHeld = false;
    mockFeedPostFindMany.mockResolvedValue([
      { id: POST_ID_1, barbershopId: BARBERSHOP_ID, title: "P1", ctaText: null },
    ]);
    mockBarbershopFindMany.mockResolvedValue([
      {
        id: BARBERSHOP_ID,
        name: "Barber Shop",
        logoUrl: null,
        whatsapp: null,
        businessSegment: "BARBERSHOP",
        autoPostLastDate: null,
      },
    ]);
    mockScheduleFindFirst.mockResolvedValue({
      isOpen: true,
      openTime: "09:00",
      closeTime: "19:00",
    });

    await handler();

    expect(mockFeedPostUpdateMany).not.toHaveBeenCalled();
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalled();
  });
});

describe("schedulePostPublisher — flag POSTS_ENABLED", () => {
  const log = {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  };

  const mockCronSchedule = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.env.POSTS_ENABLED = "true";
    delete process.env.CRON_POST_PUBLISHER_SCHEDULE;
    vi.doUnmock("node-cron");
  });

  it("POSTS_ENABLED=false: o cron NÃO é agendado e nada é publicado", async () => {
    process.env.POSTS_ENABLED = "false";
    vi.resetModules();
    vi.doMock("node-cron", () => ({
      default: { schedule: (...args: unknown[]) => mockCronSchedule(...args) },
    }));

    const mod = await import("./postPublisher.cron");
    mod.schedulePostPublisher(log);

    expect(mockCronSchedule).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      { flag: "POSTS_ENABLED" },
      "Módulo de Posts desligado — cron de publicação de posts não agendado"
    );
    // Um único log — nada de spam por boot/minuto.
    expect(log.info).toHaveBeenCalledTimes(1);
  });

  it("POSTS_ENABLED=true: o cron é agendado normalmente", async () => {
    process.env.POSTS_ENABLED = "true";
    vi.resetModules();
    vi.doMock("node-cron", () => ({
      default: { schedule: (...args: unknown[]) => mockCronSchedule(...args) },
    }));

    const mod = await import("./postPublisher.cron");
    mod.schedulePostPublisher(log);

    expect(mockCronSchedule).toHaveBeenCalledTimes(1);
    expect(mockCronSchedule.mock.calls[0]?.[0]).toBe("*/5 * * * *");
  });

  it("usa a agenda configurada por env", async () => {
    process.env.POSTS_ENABLED = "true";
    process.env.CRON_POST_PUBLISHER_SCHEDULE = "*/7 * * * *";
    vi.resetModules();
    vi.doMock("node-cron", () => ({
      default: { schedule: (...args: unknown[]) => mockCronSchedule(...args) },
    }));

    const mod = await import("./postPublisher.cron");
    mod.schedulePostPublisher(log);

    expect(mockCronSchedule.mock.calls[0]?.[0]).toBe("*/7 * * * *");
    delete process.env.CRON_POST_PUBLISHER_SCHEDULE;
  });
});
