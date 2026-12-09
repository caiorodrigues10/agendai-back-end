/// <reference types="vitest/globals" />
import type { FastifyRequest, FastifyReply } from "fastify";

// --- Mock prisma ---
const mockBarbershopFindUnique = vi.fn();
const mockServiceFindMany = vi.fn();
const mockScheduleFindFirst = vi.fn();
const mockFeedPostCreate = vi.fn();
const mockFeedPostFindUnique = vi.fn();
const mockFeedPostUpdate = vi.fn();
const mockFeedPostUpdateMany = vi.fn();
const mockFeedPostDeleteMany = vi.fn();
const mockFeedPostCount = vi.fn();
const mockFeedPostFindMany = vi.fn();
const mockSalonClientCount = vi.fn();
const mockPostMediaFindFirst = vi.fn();

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    barbershop: {
      findUnique: (...a: unknown[]) => mockBarbershopFindUnique(...a),
    },
    service: { findMany: (...a: unknown[]) => mockServiceFindMany(...a) },
    schedule: { findFirst: (...a: unknown[]) => mockScheduleFindFirst(...a) },
    feedPost: {
      create: (...a: unknown[]) => mockFeedPostCreate(...a),
      findUnique: (...a: unknown[]) => mockFeedPostFindUnique(...a),
      update: (...a: unknown[]) => mockFeedPostUpdate(...a),
      updateMany: (...a: unknown[]) => mockFeedPostUpdateMany(...a),
      deleteMany: (...a: unknown[]) => mockFeedPostDeleteMany(...a),
      count: (...a: unknown[]) => mockFeedPostCount(...a),
      findMany: (...a: unknown[]) => mockFeedPostFindMany(...a),
    },
    salonClient: { count: (...a: unknown[]) => mockSalonClientCount(...a) },
    postMedia: { findFirst: (...a: unknown[]) => mockPostMediaFindFirst(...a) },
  },
}));

// --- Mock broadcastPostToClients ---
const mockBroadcast = vi.fn().mockResolvedValue(5);
vi.mock("../services/postBroadcastService", () => ({
  broadcastPostToClients: (...a: unknown[]) => mockBroadcast(...a),
}));

// --- Mock Redis ---
const mockRedisSet = vi.fn().mockResolvedValue("OK");
vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: () => ({ set: mockRedisSet, del: vi.fn() }),
}));

// --- Mock postImageService ---
vi.mock("../services/postImageService", () => ({
  buildPostSvg: vi.fn().mockReturnValue("<svg></svg>"),
  renderPostSvgToPng: vi.fn().mockResolvedValue(Buffer.from("png")),
  pngToDataUrl: vi.fn().mockReturnValue("data:image/png;base64,aWNv"),
}));

vi.mock("tsyringe", async importOriginal => ({
  ...(await importOriginal<typeof import("tsyringe")>()),
  container: { resolve: () => ({ extractObjectName: (url: string) => url.startsWith("https://storage.example/") ? url.slice("https://storage.example/".length) : null }) },
}));

// --- Mock logger ---
vi.mock("@/shared/utils/logger", () => ({
  getModuleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

// --- Mock fetch para loadMediaDataUrl ---
globalThis.fetch = vi.fn();

import { PostsController } from "./PostsController";
import { buildPostSvg } from "../services/postImageService";

const BARBERSHOP_ID = "00000000-0000-0000-0000-000000000001";
const POST_ID = "00000000-0000-0000-0000-000000000002";
const USER_ID = "00000000-0000-0000-0000-000000000003";

function fakeReply() {
  const reply = { status: vi.fn().mockReturnThis(), send: vi.fn().mockReturnThis() };
  return reply as unknown as FastifyReply;
}

function fakeUser(overrides: Record<string, unknown> = {}) {
  return { id: USER_ID, role: "OWNER", barbershopId: BARBERSHOP_ID, ...overrides };
}

function makeDraftRow(overrides: Record<string, unknown> = {}) {
  return {
    id: POST_ID,
    barbershopId: BARBERSHOP_ID,
    type: "ANNOUNCEMENT",
    title: "Post teste",
    content: "",
    imageUrl: "data:image/png;base64,aWNv",
    likes: 0,
    _count: { comments: 0 },
    createdAt: new Date("2026-01-01"),
    status: "DRAFT",
    scheduledFor: null,
    publishedAt: null,
    postMode: "BOTH",
    ctaText: "Agende agora",
    templateKey: "agenda-aberta",
    format: "SQUARE",
    paletteKey: "brand",
    designOptions: null,
    primaryMediaId: null,
    secondaryMediaId: null,
    author: { name: "Admin" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();

  mockBarbershopFindUnique.mockResolvedValue({
    id: BARBERSHOP_ID,
    name: "Barber Test",
    logoUrl: null,
    evolutionInstanceName: "shop-connected",
  });
  mockServiceFindMany.mockResolvedValue([]);
  mockScheduleFindFirst.mockResolvedValue(null);
  mockRedisSet.mockResolvedValue("OK");
});

describe('catálogo por perfil cadastrado', () => {
  it('recomenda dez artes do salão sem ocultar outras coleções', async () => {
    mockBarbershopFindUnique.mockResolvedValue({ businessSegment: 'HAIR_SALON', targetAudience: 'UNISSEX' });
    const reply = fakeReply();
    await new PostsController().templates({ query: { barbershopId: BARBERSHOP_ID }, user: fakeUser() } as unknown as FastifyRequest, reply);
    const payload = vi.mocked(reply.send).mock.calls[0][0] as { data: { recommended: boolean; businessCategory?: string }[] };
    expect(payload.data.filter(template => template.recommended)).toHaveLength(10);
    expect(payload.data.filter(template => template.recommended).every(template => template.businessCategory === 'salao')).toBe(true);
    expect(payload.data).toHaveLength(56);
  });
  it('rejeita consulta de perfil de outro estabelecimento antes de ler o banco', async () => {
    await expect(new PostsController().templates({ query: { barbershopId: '00000000-0000-4000-8000-000000000099' }, user: fakeUser() } as unknown as FastifyRequest, fakeReply())).rejects.toMatchObject({ statusCode: 403 });
    expect(mockBarbershopFindUnique).not.toHaveBeenCalled();
  });
});

describe("PostsController — preview and updates", () => {
  it("continues rendering without an optional logo when its request times out", async () => {
    const abort = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(abort.signal);
    mockBarbershopFindUnique.mockResolvedValue({ id: BARBERSHOP_ID, name: "Barber Test", logoUrl: "https://storage.example/logo.png" });
    vi.mocked(fetch).mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
    }));
    const reply = fakeReply();
    try {
      const preview = new PostsController().preview({ query: { barbershopId: BARBERSHOP_ID }, user: fakeUser() } as unknown as FastifyRequest, reply);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("https://storage.example/logo.png", { signal: abort.signal }));
      expect(timeout).toHaveBeenCalledWith(3_000);
      abort.abort();
      await preview;
      expect(buildPostSvg).toHaveBeenCalledWith(expect.objectContaining({ logoUrl: null }));
      expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ data: { imageUrl: "data:image/png;base64,aWNv" } }));
    } finally {
      timeout.mockRestore();
    }
  });

  it("reports an interrupted uploaded photo body instead of persisting a broken image", async () => {
    const mediaId = "00000000-0000-0000-0000-000000000004";
    mockPostMediaFindFirst.mockResolvedValue({ url: "https://storage.example/photo.png" });
    vi.mocked(fetch).mockResolvedValue({ ok: true, headers: new Headers(), arrayBuffer: () => Promise.reject(new Error("aborted")) } as unknown as Response);
    await expect(new PostsController().create({ body: { barbershopId: BARBERSHOP_ID, type: "haircut", primaryMediaId: mediaId }, user: fakeUser() } as unknown as FastifyRequest, fakeReply())).rejects.toMatchObject({ statusCode: 503 });
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
  });

  it("preserves the saved image when editing the CTA and title", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow());
    mockFeedPostUpdate.mockResolvedValue(makeDraftRow({ postMode: "APPOINTMENTS" }));
    await new PostsController().update({ params: { id: POST_ID }, body: { postMode: "appointments", title: "Título editado" }, user: fakeUser() } as unknown as FastifyRequest, fakeReply());
    expect(buildPostSvg).not.toHaveBeenCalled();
    expect(mockFeedPostUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { postMode: "APPOINTMENTS", title: "Título editado" } }));
  });
});

// ---------------------------------------------------------------------------
// create — sempre nasce como rascunho
// ---------------------------------------------------------------------------
describe("PostsController.create — explicit draft by default", () => {
  it("does not replace an unavailable uploaded photo with an illustrative stock image", async () => {
    const mediaId = "00000000-0000-0000-0000-000000000004";
    mockPostMediaFindFirst.mockResolvedValue({ url: "https://storage.example/posts/photo.png" });
    vi.mocked(fetch).mockResolvedValue({ ok: false } as Response);
    await expect(new PostsController().create({ body: { barbershopId: BARBERSHOP_ID, type: "announcement", templateKey: "editorial-foto", primaryMediaId: mediaId }, user: fakeUser() } as unknown as FastifyRequest, fakeReply())).rejects.toMatchObject({ statusCode: 503 });
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
  });
  it("stores the selected salon photo itself without rendering or generating copy", async () => {
    const mediaId = "00000000-0000-0000-0000-000000000004";
    mockPostMediaFindFirst.mockResolvedValue({ url: "https://storage.example/photo.jpg" });
    vi.mocked(fetch).mockResolvedValue(new Response("foto", { headers: { "content-type": "image/jpeg" } }));
    mockFeedPostCreate.mockResolvedValue(makeDraftRow());
    await new PostsController().create({ body: { barbershopId: BARBERSHOP_ID, type: "haircut", primaryMediaId: mediaId }, user: fakeUser() } as unknown as FastifyRequest, fakeReply());
    expect(mockPostMediaFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: mediaId, barbershopId: BARBERSHOP_ID } }));
    expect(mockFeedPostCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      primaryMediaId: mediaId, imageUrl: "data:image/jpeg;base64,Zm90bw==", title: null, templateKey: "manual",
    }) }));
    expect(buildPostSvg).not.toHaveBeenCalled();
  });

  it("stores the author's title and caption without fetching media or generating an image", async () => {
    mockFeedPostCreate.mockResolvedValue(makeDraftRow());
    const fields = { title: "Atendimento especial", content: "Neste sábado abrimos às oito." };
    await new PostsController().create({ body: { barbershopId: BARBERSHOP_ID, type: "announcement", ...fields }, user: fakeUser() } as unknown as FastifyRequest, fakeReply());
    expect(mockFeedPostCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      ...fields, imageUrl: null, templateKey: "manual",
    }) }));
    expect(buildPostSvg).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("persists an uploaded video and returns it to the editor", async () => {
    const videoUrl = `https://storage.example/posts/video-${BARBERSHOP_ID}-123.mp4`;
    mockFeedPostCreate.mockResolvedValue(makeDraftRow({ videoUrl }));
    const reply = fakeReply();
    await new PostsController().create({ body: { barbershopId: BARBERSHOP_ID, type: "announcement", content: "Nos bastidores", videoUrl }, user: fakeUser() } as unknown as FastifyRequest, reply);
    expect(mockFeedPostCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ videoUrl, content: "Nos bastidores" }) }));
    expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ videoUrl }) }));
  });

  it("rejects videos uploaded for another salon", async () => {
    await expect(new PostsController().create({ body: { barbershopId: BARBERSHOP_ID, type: "announcement", videoUrl: "https://storage.example/posts/video-other-123.mp4" }, user: fakeUser() } as unknown as FastifyRequest, fakeReply())).rejects.toMatchObject({ statusCode: 400 });
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
  });
  it("rejects a forged tenant filename on an external origin", async () => {
    const videoUrl = `https://untrusted.example/posts/video-${BARBERSHOP_ID}-123.mp4`;
    await expect(new PostsController().create({ body: { barbershopId: BARBERSHOP_ID, type: "announcement", videoUrl }, user: fakeUser() } as unknown as FastifyRequest, fakeReply())).rejects.toMatchObject({ statusCode: 400 });
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
  });
  it("creates a DRAFT post without broadcasting WhatsApp", async () => {
    mockFeedPostCreate.mockResolvedValue(makeDraftRow());

    const controller = new PostsController();
    const request = {
      body: {
        barbershopId: BARBERSHOP_ID,
        type: "announcement",
        postMode: "both",
        title: "Post teste",
      },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await controller.create(request, fakeReply());

    expect(mockFeedPostCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "DRAFT" }),
      })
    );
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("creates SCHEDULED post when scheduledFor is in the future", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    mockFeedPostCreate.mockResolvedValue(makeDraftRow({ status: "SCHEDULED", scheduledFor: new Date(future) }));

    const controller = new PostsController();
    const request = {
      body: {
        barbershopId: BARBERSHOP_ID,
        type: "announcement",
        postMode: "both",
        scheduledFor: future,
        content: "Amanhã abrimos às 10h",
      },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await controller.create(request, fakeReply());

    expect(mockFeedPostCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SCHEDULED" }),
      })
    );
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("rejects past scheduledFor before creating", async () => {
    const controller = new PostsController();
    const request = {
      body: {
        barbershopId: BARBERSHOP_ID,
        type: "announcement",
        postMode: "both",
        scheduledFor: new Date(Date.now() - 1000).toISOString(),
      },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await expect(controller.create(request, fakeReply())).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining("futuro"),
    });
    expect(mockFeedPostCreate).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// publish — ação explícita, atômica, sem WhatsApp
// ---------------------------------------------------------------------------
describe("PostsController.publish — explicit action, atomic, no WhatsApp", () => {
  it("rejects an empty draft when publishing even if it has a CTA", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ title: "   ", content: "", imageUrl: null, videoUrl: null }));
    await expect(new PostsController().publish({ params: { id: POST_ID }, user: fakeUser() } as unknown as FastifyRequest, fakeReply())).rejects.toMatchObject({ statusCode: 400 });
    expect(mockFeedPostUpdateMany).not.toHaveBeenCalled();
  });
  it("does not publish a before/after template without both real photos", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ templateKey: "antes-depois" }));
    await expect(new PostsController().publish({ params: { id: POST_ID }, user: fakeUser() } as unknown as FastifyRequest, fakeReply())).rejects.toMatchObject({ statusCode: 400 });
    expect(mockFeedPostUpdateMany).not.toHaveBeenCalled();
  });
  it("publishes a DRAFT post without calling WhatsApp", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow());
    mockFeedPostUpdateMany.mockResolvedValue({ count: 1 });
    mockFeedPostFindUnique.mockResolvedValueOnce(makeDraftRow()).mockResolvedValueOnce(
      makeDraftRow({ status: "PUBLISHED", publishedAt: new Date() })
    );

    const controller = new PostsController();
    const request = {
      params: { id: POST_ID },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await controller.publish(request, fakeReply());

    expect(mockFeedPostUpdateMany).toHaveBeenCalledWith({
      where: { id: POST_ID, status: { in: ["DRAFT", "SCHEDULED"] } },
      data: expect.objectContaining({ status: "PUBLISHED" }),
    });
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("returns 409 when post is already published", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "PUBLISHED" }));
    mockFeedPostUpdateMany.mockResolvedValue({ count: 0 });

    const controller = new PostsController();
    const request = {
      params: { id: POST_ID },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await expect(controller.publish(request, fakeReply())).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining("já está publicado"),
    });
  });

  it("does not require WhatsApp to publish", async () => {
    mockBarbershopFindUnique.mockResolvedValue({
      id: BARBERSHOP_ID,
      name: "Barber Test",
      logoUrl: null,
      evolutionInstanceName: null,
    });
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow());
    mockFeedPostUpdateMany.mockResolvedValue({ count: 1 });
    mockFeedPostFindUnique.mockResolvedValueOnce(makeDraftRow());

    const controller = new PostsController();
    const request = {
      params: { id: POST_ID },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await expect(controller.publish(request, fakeReply())).resolves.toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// cancelSchedule — volta para rascunho
// ---------------------------------------------------------------------------
describe("PostsController.cancelSchedule", () => {
  it("moves a SCHEDULED post back to DRAFT", async () => {
    mockFeedPostFindUnique
      .mockResolvedValueOnce(makeDraftRow({ status: "SCHEDULED" }))
      .mockResolvedValueOnce(makeDraftRow({ status: "DRAFT" }));
    mockFeedPostUpdateMany.mockResolvedValue({ count: 1 });

    const controller = new PostsController();
    const request = {
      params: { id: POST_ID },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await controller.cancelSchedule(request, fakeReply());

    expect(mockFeedPostUpdateMany).toHaveBeenCalledWith({
      where: { id: POST_ID, barbershopId: BARBERSHOP_ID, status: "SCHEDULED" },
      data: expect.objectContaining({ status: "DRAFT", scheduledFor: null }),
    });
  });

  it("rejects cancel on post that is not scheduled", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "DRAFT" }));

    const controller = new PostsController();
    const request = {
      params: { id: POST_ID },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await expect(controller.cancelSchedule(request, fakeReply())).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining("não está agendado"),
    });
  });
});

// ---------------------------------------------------------------------------
// sendWhatsapp — ação separada com lock
// ---------------------------------------------------------------------------
describe("PostsController.sendWhatsapp — explicit, idempotent", () => {
  it("enqueues WhatsApp broadcast when post is published and shop is connected", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "PUBLISHED" }));
    mockBroadcast.mockResolvedValue(12);

    const controller = new PostsController();
    const request = {
      params: { id: POST_ID },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await controller.sendWhatsapp(request, fakeReply());

    expect(mockBroadcast).toHaveBeenCalledWith(
      BARBERSHOP_ID,
      POST_ID,
      "Post teste",
      "Agende agora"
    );
  });

  it("rejects envio for non-published post", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "DRAFT" }));

    const controller = new PostsController();
    const request = {
      params: { id: POST_ID },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await expect(controller.sendWhatsapp(request, fakeReply())).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining("Publique o post"),
    });
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("rejects envio when shop is not WhatsApp-connected", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "PUBLISHED" }));
    mockBarbershopFindUnique.mockResolvedValue({
      id: BARBERSHOP_ID,
      name: "Barber Test",
      logoUrl: null,
      evolutionInstanceName: null,
    });

    const controller = new PostsController();
    const request = {
      params: { id: POST_ID },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await expect(controller.sendWhatsapp(request, fakeReply())).rejects.toMatchObject({
      statusCode: expect.any(Number),
    });
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("blocks double-send within lock window", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "PUBLISHED" }));
    mockRedisSet.mockResolvedValue(null); // lock not acquired — já existe

    const controller = new PostsController();
    const request = {
      params: { id: POST_ID },
      user: fakeUser(),
    } as unknown as FastifyRequest;

    await expect(controller.sendWhatsapp(request, fakeReply())).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining("recentemente"),
    });
    expect(mockBroadcast).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// whatsappAudience — prévia de público
// ---------------------------------------------------------------------------
describe("PostsController.whatsappAudience", () => {
  it("returns eligible client count and connection status", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "PUBLISHED" }));
    mockSalonClientCount.mockResolvedValue(7);
    mockBarbershopFindUnique.mockResolvedValue({
      evolutionInstanceName: "shop-connected",
    });

    const controller = new PostsController();
    const request = {
      params: { id: POST_ID },
      user: fakeUser(),
    } as unknown as FastifyRequest;
    const reply = fakeReply();

    await controller.whatsappAudience(request, reply);

    expect(reply.send).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eligible: 7,
          whatsappConnected: true,
        }),
      })
    );
  });
});

// ---------------------------------------------------------------------------
// list — paginação por status
// ---------------------------------------------------------------------------
describe("PostsController.list — paginated by status", () => {
  it("returns posts with meta pagination", async () => {
    mockFeedPostFindMany.mockResolvedValue([
      makeDraftRow(), makeDraftRow({ id: "post-2", title: "Post 2" }),
    ]);
    mockFeedPostCount.mockResolvedValue(2);

    const controller = new PostsController();
    const request = {
      query: { barbershopId: BARBERSHOP_ID, status: "published", page: 1, limit: 12 },
      user: fakeUser(),
    } as unknown as FastifyRequest;
    const reply = fakeReply();

    await controller.list(request, reply);

    expect(reply.send).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: expect.arrayContaining([expect.objectContaining({ id: POST_ID })]),
        meta: expect.objectContaining({ total: 2, page: 1, limit: 12 }),
      })
    );
  });
});


describe("PostsController — guarded scheduling transitions", () => {
  const future = () => new Date(Date.now() + 60_000).toISOString();
  const request = (scheduledFor = future()) => ({
    params: { id: POST_ID }, body: { scheduledFor }, user: fakeUser(),
  } as unknown as FastifyRequest);

  beforeEach(() => {
    mockFeedPostFindUnique.mockReset();
    mockFeedPostUpdate.mockReset();
    mockFeedPostUpdateMany.mockReset();
    mockFeedPostUpdateMany.mockResolvedValue({ count: 1 });
  });

  it("schedules a draft atomically and preserves a valid future time under five minutes", async () => {
    const scheduledFor = future();
    mockFeedPostFindUnique
      .mockResolvedValueOnce(makeDraftRow())
      .mockResolvedValueOnce(makeDraftRow({ status: "SCHEDULED", scheduledFor: new Date(scheduledFor) }));
    const reply = fakeReply();

    await new PostsController().schedule(request(scheduledFor), reply);

    expect(mockFeedPostUpdateMany).toHaveBeenCalledWith({
      where: { id: POST_ID, barbershopId: BARBERSHOP_ID, status: "DRAFT" },
      data: { status: "SCHEDULED", scheduledFor: new Date(scheduledFor), publishedAt: null },
    });
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
    expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "scheduled", scheduledFor: new Date(scheduledFor).getTime() }),
    }));
  });

  it("reschedules a scheduled post with its current status as the write condition", async () => {
    const scheduledFor = future();
    mockFeedPostFindUnique
      .mockResolvedValueOnce(makeDraftRow({ status: "SCHEDULED" }))
      .mockResolvedValueOnce(makeDraftRow({ status: "SCHEDULED", scheduledFor: new Date(scheduledFor) }));

    await new PostsController().schedule(request(scheduledFor), fakeReply());

    expect(mockFeedPostUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: POST_ID, barbershopId: BARBERSHOP_ID, status: "SCHEDULED" },
    }));
  });

  it("rejects scheduling a published post without changing publishedAt", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "PUBLISHED", publishedAt: new Date() }));

    await expect(new PostsController().schedule(request(), fakeReply())).rejects.toMatchObject({
      statusCode: 409, message: expect.stringContaining("Reutilize"),
    });

    expect(mockFeedPostUpdateMany).not.toHaveBeenCalled();
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
  });

  it("does not overwrite publication that wins the race with scheduling", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow());
    // Simulates a concurrent publisher winning before the guarded UPDATE.
    mockFeedPostUpdateMany.mockResolvedValue({ count: 0 });

    await expect(new PostsController().schedule(request(), fakeReply())).rejects.toMatchObject({
      statusCode: 409, message: expect.stringContaining("status do post mudou"),
    });

    expect(mockFeedPostUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: POST_ID, status: "DRAFT" }),
    }));
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
    expect(mockFeedPostFindUnique).toHaveBeenCalledTimes(1);
  });

  it("does not revert publication that wins the race with cancelling a schedule", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "SCHEDULED" }));
    mockFeedPostUpdateMany.mockResolvedValue({ count: 0 });

    await expect(new PostsController().cancelSchedule(request(), fakeReply())).rejects.toMatchObject({
      statusCode: 409, message: expect.stringContaining("status do post mudou"),
    });

    expect(mockFeedPostUpdateMany).toHaveBeenCalledWith({
      where: { id: POST_ID, barbershopId: BARBERSHOP_ID, status: "SCHEDULED" },
      data: { status: "DRAFT", scheduledFor: null },
    });
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
    expect(mockFeedPostFindUnique).toHaveBeenCalledTimes(1);
  });

  it("rejects cancelling a post that was already published without writes", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "PUBLISHED", publishedAt: new Date() }));

    await expect(new PostsController().cancelSchedule(request(), fakeReply())).rejects.toMatchObject({ statusCode: 400 });

    expect(mockFeedPostUpdateMany).not.toHaveBeenCalled();
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
  });

  it("rejects a past schedule before the guarded write", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow());

    await expect(new PostsController().schedule(request(new Date(Date.now() - 60_000).toISOString()), fakeReply())).rejects.toMatchObject({
      statusCode: 400, message: expect.stringContaining("futuro"),
    });

    expect(mockFeedPostUpdateMany).not.toHaveBeenCalled();
  });

  it.each(["schedule", "cancelSchedule"] as const)("%s keeps tenant authorization before any write", async action => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ barbershopId: "another-salon", status: "SCHEDULED" }));

    await expect(new PostsController()[action](request(), fakeReply())).rejects.toMatchObject({ statusCode: 403 });

    expect(mockFeedPostUpdateMany).not.toHaveBeenCalled();
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
  });

  it.each(["schedule", "cancelSchedule"] as const)("%s handles deletion after the guarded update without a 500", async action => {
    mockFeedPostFindUnique
      .mockResolvedValueOnce(makeDraftRow({ status: "SCHEDULED" }))
      .mockResolvedValueOnce(null);

    await expect(new PostsController()[action](request(), fakeReply())).rejects.toMatchObject({ statusCode: 404 });

    expect(mockFeedPostUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockFeedPostUpdate).not.toHaveBeenCalled();
  });
});


describe("PostsController.delete — guarded draft/scheduled removal", () => {
  const request = () => ({ params: { id: POST_ID }, user: fakeUser() } as unknown as FastifyRequest);

  beforeEach(() => {
    mockFeedPostFindUnique.mockReset();
    mockFeedPostDeleteMany.mockReset();
    mockFeedPostDeleteMany.mockResolvedValue({ count: 1 });
  });

  it.each(["DRAFT", "SCHEDULED"])("removes a %s post only while its tenant and status still match", async status => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status }));
    const reply = fakeReply();

    await new PostsController().delete(request(), reply);

    expect(mockFeedPostDeleteMany).toHaveBeenCalledWith({
      where: { id: POST_ID, barbershopId: BARBERSHOP_ID, status },
    });
    expect(reply.status).toHaveBeenCalledWith(200);
    expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it("does not delete a post published between the read and the guarded removal", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "SCHEDULED" }));
    mockFeedPostDeleteMany.mockResolvedValue({ count: 0 });
    const reply = fakeReply();

    await expect(new PostsController().delete(request(), reply)).rejects.toMatchObject({
      statusCode: 409, message: expect.stringContaining("status do post mudou"),
    });

    expect(mockFeedPostDeleteMany).toHaveBeenCalledWith({
      where: { id: POST_ID, barbershopId: BARBERSHOP_ID, status: "SCHEDULED" },
    });
    expect(reply.send).not.toHaveBeenCalled();
  });

  it("preserves the existing rejection of published posts without attempting removal", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ status: "PUBLISHED" }));

    await expect(new PostsController().delete(request(), fakeReply())).rejects.toMatchObject({
      statusCode: 400, message: expect.stringContaining("use o feed"),
    });

    expect(mockFeedPostDeleteMany).not.toHaveBeenCalled();
  });

  it("keeps tenant authorization before removal", async () => {
    mockFeedPostFindUnique.mockResolvedValue(makeDraftRow({ barbershopId: "another-salon" }));

    await expect(new PostsController().delete(request(), fakeReply())).rejects.toMatchObject({ statusCode: 403 });

    expect(mockFeedPostDeleteMany).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing post without attempting removal", async () => {
    mockFeedPostFindUnique.mockResolvedValue(null);

    await expect(new PostsController().delete(request(), fakeReply())).rejects.toMatchObject({ statusCode: 404 });

    expect(mockFeedPostDeleteMany).not.toHaveBeenCalled();
  });
});
