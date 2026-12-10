/// <reference types="vitest/globals" />
import type { FastifyReply, FastifyRequest } from "fastify";

// --- Mock prisma ---
const mockPostMediaFindMany = vi.fn();
const mockPostMediaCount = vi.fn();
const mockPostMediaCreate = vi.fn();
const mockPostMediaFindUnique = vi.fn();
const mockPostMediaUpdate = vi.fn();
const mockPostMediaDelete = vi.fn();
const mockFeedPostCount = vi.fn();

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    postMedia: {
      findMany: (...a: unknown[]) => mockPostMediaFindMany(...a),
      count: (...a: unknown[]) => mockPostMediaCount(...a),
      create: (...a: unknown[]) => mockPostMediaCreate(...a),
      findUnique: (...a: unknown[]) => mockPostMediaFindUnique(...a),
      update: (...a: unknown[]) => mockPostMediaUpdate(...a),
      delete: (...a: unknown[]) => mockPostMediaDelete(...a),
    },
    feedPost: {
      count: (...a: unknown[]) => mockFeedPostCount(...a),
    },
  },
}));

// --- Mock storage ---
const mockUploadBuffer = vi.fn().mockResolvedValue({ publicUrl: "https://cdn.example.com/m.png", objectName: "posts-media/m.png" });
vi.mock("tsyringe", async importOriginal => ({
  ...(await importOriginal<typeof import("tsyringe")>()),
  container: { resolve: () => ({ uploadBuffer: mockUploadBuffer }) },
}));

import { AppError } from "@/shared/errors/AppError";
import { GALLERY_MAX_PHOTOS, PostMediaController } from "./PostMediaController";

const BARBERSHOP_ID = "00000000-0000-0000-0000-000000000001";
const MEDIA_ID = "00000000-0000-0000-0000-000000000002";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

function fakeReply() {
  const reply = { status: vi.fn().mockReturnThis(), send: vi.fn().mockReturnThis() };
  return reply as unknown as FastifyReply;
}

function fakeRequest(overrides: Record<string, unknown> = {}) {
  return {
    user: { id: "user-1", role: "OWNER", barbershopId: BARBERSHOP_ID },
    params: {},
    query: {},
    body: {},
    ...overrides,
  } as unknown as FastifyRequest;
}

async function* fakeParts(items: Array<Record<string, unknown>>) {
  for (const item of items) yield item;
}

function mediaRow(overrides: Record<string, unknown> = {}) {
  return {
    id: MEDIA_ID,
    barbershopId: BARBERSHOP_ID,
    url: "https://cdn.example.com/m.png",
    objectName: "posts-media/m.png",
    mimeType: "image/png",
    size: PNG.byteLength,
    inGallery: false,
    createdAt: new Date("2026-10-01"),
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());

/** Multipart fake: fields ANTES do arquivo (ordem que o Fastify exige). */
function uploadParts(fields: Record<string, string>, file: { mimetype: string; buffer: Buffer } = { mimetype: "image/png", buffer: PNG }) {
  return fakeParts([
    ...Object.entries(fields).map(([fieldname, value]) => ({ type: "field", fieldname, value })),
    { type: "file", mimetype: file.mimetype, toBuffer: async () => file.buffer },
  ]);
}

/** Upload de referência: grava `data` no mock e devolve a linha criada. */
async function runUpload(fields: Record<string, string> = {}) {
  mockPostMediaCount.mockResolvedValue(0);
  mockPostMediaCreate.mockImplementation(async (args: { data: Record<string, unknown> }) =>
    mediaRow({ ...args.data, id: MEDIA_ID })
  );
  const controller = new PostMediaController();
  const reply = fakeReply();
  await controller.upload(
    fakeRequest({ params: { barbershopId: BARBERSHOP_ID }, parts: () => uploadParts(fields) }),
    reply
  );
  return { reply, data: (mockPostMediaCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data };
}

/** Upload que deve falhar antes de tocar no storage. */
async function uploadError(fields: Record<string, string>) {
  const controller = new PostMediaController();
  const promise = controller.upload(
    fakeRequest({ params: { barbershopId: BARBERSHOP_ID }, parts: () => uploadParts(fields) }),
    fakeReply()
  );
  return promise.catch((e: unknown) => e);
}

describe("PostMediaController — galeria (inGallery)", () => {
  it("list filtra pela galeria quando inGallery=true", async () => {
    mockPostMediaFindMany.mockResolvedValueOnce([]);
    const controller = new PostMediaController();
    const reply = fakeReply();
    await controller.list(
      fakeRequest({ query: { barbershopId: BARBERSHOP_ID, inGallery: "true" } }),
      reply
    );
    expect(mockPostMediaFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { barbershopId: BARBERSHOP_ID, inGallery: true },
    }));
    expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ success: true, data: [] }));
  });

  it("upload cria a foto na galeria mesmo sem o campo inGallery", async () => {
    mockPostMediaCount.mockResolvedValueOnce(0);
    mockPostMediaCreate.mockResolvedValueOnce(mediaRow({ inGallery: true }));
    const controller = new PostMediaController();
    const reply = fakeReply();
    await controller.upload(
      fakeRequest({
        params: { barbershopId: BARBERSHOP_ID },
        parts: () => fakeParts([
          { type: "file", mimetype: "image/png", toBuffer: async () => PNG },
        ]),
      }),
      reply
    );
    expect(mockPostMediaCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ inGallery: true, title: null, priceCents: null }),
    }));
    expect(reply.status).toHaveBeenCalledWith(201);
    expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      data: expect.objectContaining({ inGallery: true }),
    }));
  });

  it("upload rejeita a 31ª foto da galeria com 400 e mensagem clara (sem enviar ao storage)", async () => {
    mockPostMediaCount.mockResolvedValueOnce(GALLERY_MAX_PHOTOS);
    const controller = new PostMediaController();
    const promise = controller.upload(
      fakeRequest({
        params: { barbershopId: BARBERSHOP_ID },
        parts: () => fakeParts([
          { type: "file", mimetype: "image/png", toBuffer: async () => PNG },
        ]),
      }),
      fakeReply()
    );
    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({
      statusCode: 400,
      message: `Sua galeria já tem ${GALLERY_MAX_PHOTOS} fotos. Remova uma foto para enviar outra.`,
    });
    expect(mockUploadBuffer).not.toHaveBeenCalled();
    expect(mockPostMediaCreate).not.toHaveBeenCalled();
  });

  it("list recusa mídia de outro tenant (403)", async () => {
    const controller = new PostMediaController();
    const promise = controller.list(
      fakeRequest({
        query: { barbershopId: "00000000-0000-0000-0000-0000000000ff", inGallery: "true" },
      }),
      fakeReply()
    );
    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 403 });
    expect(mockPostMediaFindMany).not.toHaveBeenCalled();
  });

  it("remove apaga foto de galeria sem bloqueio (foto de galeria não é usada em post)", async () => {
    mockPostMediaFindUnique.mockResolvedValueOnce(mediaRow({ inGallery: true }));
    mockPostMediaDelete.mockResolvedValueOnce(mediaRow({ inGallery: true }));
    const controller = new PostMediaController();
    const reply = fakeReply();
    await controller.remove(fakeRequest({ params: { id: MEDIA_ID } }), reply);
    expect(mockFeedPostCount).not.toHaveBeenCalled();
    expect(mockPostMediaDelete).toHaveBeenCalledWith(expect.objectContaining({ where: { id: MEDIA_ID } }));
    expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it("remove bloqueia foto em uso por rascunho/post agendado (409)", async () => {
    mockPostMediaFindUnique.mockResolvedValueOnce(mediaRow({ inGallery: false }));
    mockFeedPostCount.mockResolvedValueOnce(1);
    const controller = new PostMediaController();
    const promise = controller.remove(fakeRequest({ params: { id: MEDIA_ID } }), fakeReply());
    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 409 });
    expect(mockPostMediaDelete).not.toHaveBeenCalled();
  });

  it("update alterna para fora da galeria sem contar capacidade", async () => {
    mockPostMediaFindUnique.mockResolvedValueOnce(mediaRow({ inGallery: true }));
    mockPostMediaUpdate.mockResolvedValueOnce(mediaRow({ inGallery: false }));
    const controller = new PostMediaController();
    await controller.update(
      fakeRequest({ params: { id: MEDIA_ID }, body: { inGallery: false } }),
      fakeReply()
    );
    expect(mockPostMediaCount).not.toHaveBeenCalled();
    expect(mockPostMediaUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: { inGallery: false },
    }));
  });

  it("update para dentro da galeria respeita o limite de fotos (400 com mensagem clara)", async () => {
    mockPostMediaFindUnique.mockResolvedValueOnce(mediaRow({ inGallery: false }));
    mockPostMediaCount.mockResolvedValueOnce(GALLERY_MAX_PHOTOS);
    const controller = new PostMediaController();
    const promise = controller.update(
      fakeRequest({ params: { id: MEDIA_ID }, body: { inGallery: true } }),
      fakeReply()
    );
    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 400, message: expect.stringContaining(`Sua galeria já tem ${GALLERY_MAX_PHOTOS} fotos`) });
    expect(mockPostMediaUpdate).not.toHaveBeenCalled();
  });
});

describe("PostMediaController — erros amigáveis do upload", () => {
  it("converte estouro de fileSize (multipart) em 413 com mensagem amigável", async () => {
    async function* tooLargeParts(): AsyncGenerator<never> {
      const err = Object.assign(new Error("request file too large"), { code: "FST_REQ_FILE_TOO_LARGE" });
      throw err;
    }
    const controller = new PostMediaController();
    const promise = controller.upload(
      fakeRequest({
        params: { barbershopId: BARBERSHOP_ID },
        parts: () => tooLargeParts(),
      }),
      fakeReply()
    );
    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 413, message: expect.stringContaining("no máximo 5 MB") });
    expect(mockUploadBuffer).not.toHaveBeenCalled();
  });

  it("responde 415 para formato não suportado", async () => {
    const controller = new PostMediaController();
    const promise = controller.upload(
      fakeRequest({
        params: { barbershopId: BARBERSHOP_ID },
        parts: () => fakeParts([
          { type: "file", mimetype: "application/pdf", toBuffer: async () => Buffer.from("%PDF") },
        ]),
      }),
      fakeReply()
    );
    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 415 });
    expect(mockUploadBuffer).not.toHaveBeenCalled();
  });

  it("converte 'Invalid image file' do storage em 400 amigável (sem 500)", async () => {
    mockUploadBuffer.mockRejectedValueOnce(new Error("Invalid image file"));
    const controller = new PostMediaController();
    const promise = controller.upload(
      fakeRequest({
        params: { barbershopId: BARBERSHOP_ID },
        parts: () => fakeParts([
          { type: "file", mimetype: "image/png", toBuffer: async () => PNG },
        ]),
      }),
      fakeReply()
    );
    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 400, message: "A imagem parece inválida ou corrompida." });
    expect(mockPostMediaCreate).not.toHaveBeenCalled();
  });

  it("converte 'Failed to ping image' (PNG corrompido real do Cloudinary) em 400", async () => {
    const sdkError = Object.assign(new Error("Failed to ping image"), { http_code: 400 });
    mockUploadBuffer.mockRejectedValueOnce(sdkError);
    const controller = new PostMediaController();
    const promise = controller.upload(
      fakeRequest({
        params: { barbershopId: BARBERSHOP_ID },
        parts: () => fakeParts([
          { type: "file", mimetype: "image/png", toBuffer: async () => PNG },
        ]),
      }),
      fakeReply()
    );
    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 400, message: "A imagem parece inválida ou corrompida." });
    expect(mockPostMediaCreate).not.toHaveBeenCalled();
  });

  it("entrega URLs do Cloudinary com f_auto,q_auto sem alterar o banco", async () => {
    const cloudUrl = "https://res.cloudinary.com/demo/image/upload/v1/posts-media/m.png";
    mockPostMediaFindMany.mockResolvedValueOnce([mediaRow({ url: cloudUrl })]);
    const controller = new PostMediaController();
    const reply = fakeReply();
    await controller.list(fakeRequest({ query: { barbershopId: BARBERSHOP_ID } }), reply);
    const payload = (reply.send as ReturnType<typeof vi.fn>).mock.calls[0][0] as { data: Array<{ url: string }> };
    expect(payload.data[0].url).toBe("https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1/posts-media/m.png");
  });
});

describe("PostMediaController — nome e preço opcionais na foto", () => {
  it("upload sem nome e sem preço grava title/priceCents null", async () => {
    const { data } = await runUpload();
    expect(data).toMatchObject({ inGallery: true, title: null, priceCents: null });
    expect(mockUploadBuffer).toHaveBeenCalledTimes(1);
  });

  it("upload só com nome do serviço", async () => {
    const { data } = await runUpload({ title: "Corte + barba" });
    expect(data).toMatchObject({ title: "Corte + barba", priceCents: null });
  });

  it("upload só com preço em centavos (string do multipart vira inteiro)", async () => {
    const { data } = await runUpload({ priceCents: "4500" });
    expect(data).toMatchObject({ title: null, priceCents: 4500 });
  });

  it("upload com nome e preço", async () => {
    const { reply, data } = await runUpload({ title: "Barba terça", priceCents: "2500" });
    expect(data).toMatchObject({ title: "Barba terça", priceCents: 2500 });
    expect(reply.status).toHaveBeenCalledWith(201);
  });

  it("nome com mais de 120 caracteres → 400 PT-BR sem enviar ao storage", async () => {
    const err = await uploadError({ title: "x".repeat(121) });
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 400, message: "Máximo de 120 caracteres." });
    expect(mockUploadBuffer).not.toHaveBeenCalled();
    expect(mockPostMediaCreate).not.toHaveBeenCalled();
  });

  it("preço negativo → 400 PT-BR sem enviar ao storage", async () => {
    const err = await uploadError({ priceCents: "-1" });
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 400, message: "Preço não pode ser negativo." });
    expect(mockUploadBuffer).not.toHaveBeenCalled();
    expect(mockPostMediaCreate).not.toHaveBeenCalled();
  });

  it("preço que não é número → 400 PT-BR sem enviar ao storage", async () => {
    const err = await uploadError({ priceCents: "gratis" });
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 400, message: "Preço inválido." });
    expect(mockUploadBuffer).not.toHaveBeenCalled();
  });

  it("preço acima do máximo → 400 PT-BR sem enviar ao storage", async () => {
    const err = await uploadError({ priceCents: "100000001" });
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 400, message: "Preço muito alto." });
    expect(mockUploadBuffer).not.toHaveBeenCalled();
  });

  it("preço vazio não vira 0 (fica sem preço informado)", async () => {
    const { data } = await runUpload({ priceCents: "" });
    expect(data.priceCents).toBeNull();
  });

  it("inGallery=false não entra na galeria pública nem conta no limite de 30", async () => {
    const { data } = await runUpload({ inGallery: "false" });
    expect(data.inGallery).toBe(false);
    // Sem checagem de capacidade: foto de biblioteca não disputa as 30 vagas.
    expect(mockPostMediaCount).not.toHaveBeenCalled();
  });

  it("inGallery=true continua respeitando o limite de 30", async () => {
    mockPostMediaCount.mockResolvedValue(GALLERY_MAX_PHOTOS);
    const controller = new PostMediaController();
    const promise = controller.upload(
      fakeRequest({ params: { barbershopId: BARBERSHOP_ID }, parts: () => uploadParts({ inGallery: "true" }) }),
      fakeReply()
    );
    const err = await promise.catch((e: unknown) => e);
    expect(err).toMatchObject({ statusCode: 400 });
    expect(mockUploadBuffer).not.toHaveBeenCalled();
  });

  it("update seta nome e preço junto com inGallery", async () => {
    mockPostMediaFindUnique.mockResolvedValueOnce(mediaRow({ inGallery: true }));
    mockPostMediaUpdate.mockResolvedValueOnce(mediaRow({ inGallery: true, title: "Platinado", priceCents: 120000 }));
    const controller = new PostMediaController();
    await controller.update(
      fakeRequest({
        params: { id: MEDIA_ID },
        body: { inGallery: true, title: "Platinado", priceCents: 120000 },
      }),
      fakeReply()
    );
    expect(mockPostMediaUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: { inGallery: true, title: "Platinado", priceCents: 120000 },
    }));
  });

  it("update limpa nome e preço com null", async () => {
    mockPostMediaFindUnique.mockResolvedValueOnce(mediaRow({ inGallery: true, title: "Velho", priceCents: 10 }));
    mockPostMediaUpdate.mockResolvedValueOnce(mediaRow({ inGallery: true, title: null, priceCents: null }));
    const controller = new PostMediaController();
    await controller.update(
      fakeRequest({ params: { id: MEDIA_ID }, body: { title: null, priceCents: null } }),
      fakeReply()
    );
    expect(mockPostMediaUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: { title: null, priceCents: null },
    }));
  });

  it("update não mexe no que não veio no body (undefined não apaga valor)", async () => {
    mockPostMediaFindUnique.mockResolvedValueOnce(mediaRow({ inGallery: true }));
    mockPostMediaUpdate.mockResolvedValueOnce(mediaRow({ inGallery: true, title: "Só nome" }));
    const controller = new PostMediaController();
    await controller.update(
      fakeRequest({ params: { id: MEDIA_ID }, body: { title: "Só nome" } }),
      fakeReply()
    );
    const data = (mockPostMediaUpdate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data).toEqual({ title: "Só nome" });
    expect(data).not.toHaveProperty("priceCents");
    expect(data).not.toHaveProperty("inGallery");
  });

  it("update com preço inválido responde 400 PT-BR sem tocar no banco", async () => {
    mockPostMediaFindUnique.mockResolvedValueOnce(mediaRow({ inGallery: true }));
    const controller = new PostMediaController();
    const promise = controller.update(
      fakeRequest({ params: { id: MEDIA_ID }, body: { priceCents: -5 } }),
      fakeReply()
    );
    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 400, message: "Preço não pode ser negativo." });
    expect(mockPostMediaUpdate).not.toHaveBeenCalled();
  });

  it("list devolve title e priceCents para o painel do dono", async () => {
    // Linha com a forma do `mediaSelect` (o select nunca traz objectName/uploadedBy).
    mockPostMediaFindMany.mockResolvedValueOnce([
      {
        id: MEDIA_ID,
        url: "https://cdn.example.com/m.png",
        mimeType: "image/png",
        size: PNG.byteLength,
        createdAt: new Date("2026-10-01"),
        inGallery: true,
        title: "Corte",
        priceCents: 4500,
      },
    ]);
    const controller = new PostMediaController();
    const reply = fakeReply();
    await controller.list(fakeRequest({ query: { barbershopId: BARBERSHOP_ID } }), reply);
    expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ title: "Corte", priceCents: 4500 })],
    }));
    const row = (reply.send as ReturnType<typeof vi.fn>).mock.calls[0][0].data[0] as Record<string, unknown>;
    expect(row).not.toHaveProperty("objectName");
    expect(row).not.toHaveProperty("uploadedById");
  });
});
