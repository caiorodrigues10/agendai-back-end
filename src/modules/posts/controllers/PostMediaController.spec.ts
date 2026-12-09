import type { FastifyReply, FastifyRequest } from "fastify";
import sharp from "sharp";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), remove: vi.fn(),
  count: vi.fn(), uploadBuffer: vi.fn(), deleteObject: vi.fn(), deleteImageAsset: vi.fn(),
  transaction: vi.fn(), galleryCount: vi.fn(), lock: vi.fn(),
}));
vi.mock("@/libs/prismaClient", () => ({ prisma: {
  $transaction: mocks.transaction,
  postMedia: { findMany: mocks.findMany, findUnique: mocks.findUnique, create: mocks.create, delete: mocks.remove },
  feedPost: { count: mocks.count },
} }));
vi.mock("tsyringe", () => ({ container: { resolve: () => ({ uploadBuffer: mocks.uploadBuffer, deleteObject: mocks.deleteObject }) } }));
vi.mock("@/shared/utils/imageAssetDeletion", () => ({ deleteImageAsset: mocks.deleteImageAsset }));

import { PostMediaController } from "./PostMediaController";

const SHOP = "11111111-1111-4111-8111-111111111111";
const OTHER_SHOP = "22222222-2222-4222-8222-222222222222";
const MEDIA = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";

function request(overrides: Record<string, unknown> = {}): FastifyRequest {
  return { user: { id: USER, role: "OWNER", barbershopId: SHOP }, log: { warn: vi.fn() }, ...overrides } as unknown as FastifyRequest;
}
function reply(): FastifyReply {
  return { status: vi.fn().mockReturnThis(), send: vi.fn().mockReturnThis() } as unknown as FastifyReply;
}
function imageParts(buffer: Buffer, mimetype = "image/png", truncated = false) {
  return () => [{ type: "file", mimetype, toBuffer: vi.fn().mockResolvedValue(buffer), file: { truncated } }];
}
async function png(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: "#123456" } }).png().toBuffer();
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.transaction.mockImplementation(callback => callback({
    $queryRaw: mocks.lock, postMedia: { count: mocks.galleryCount, create: mocks.create },
  }));
  mocks.galleryCount.mockResolvedValue(0);
  mocks.findMany.mockResolvedValue([]);
  mocks.findUnique.mockResolvedValue({ id: MEDIA, barbershopId: SHOP, url: "https://storage.example/photo.png" });
  mocks.count.mockResolvedValue(0);
  mocks.uploadBuffer.mockResolvedValue({ publicUrl: "https://storage.example/photo.png", objectName: "posts/photo.png" });
  mocks.create.mockResolvedValue({ id: MEDIA, url: "https://storage.example/photo.png" });
});

describe("PostMediaController identifiers and tenant boundary", () => {
  it("rejects a missing shop even for MASTER_ADMIN before querying all media", async () => {
    await expect(new PostMediaController().list(request({ query: {}, user: { id: USER, role: "MASTER_ADMIN" } }), reply())).rejects.toMatchObject({ name: "ZodError" });
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
  it("lists only the explicitly requested shop", async () => {
    const response = reply();
    await new PostMediaController().list(request({ query: { barbershopId: SHOP } }), response);
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { barbershopId: SHOP } }));
    expect(response.send).toHaveBeenCalledWith({ success: true, data: [] });
  });
  it("rejects another shop before reading/uploading the file", async () => {
    const parts = vi.fn();
    await expect(new PostMediaController().upload(request({ params: { barbershopId: OTHER_SHOP }, parts }), reply())).rejects.toMatchObject({ statusCode: 403 });
    expect(parts).not.toHaveBeenCalled();
    expect(mocks.uploadBuffer).not.toHaveBeenCalled();
  });
  it("rejects malformed upload and remove identifiers before persistence", async () => {
    await expect(new PostMediaController().upload(request({ params: { barbershopId: "invalid" } }), reply())).rejects.toMatchObject({ name: "ZodError" });
    await expect(new PostMediaController().remove(request({ params: { id: "invalid" } }), reply())).rejects.toMatchObject({ name: "ZodError" });
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });
  it("does not remove another shop's image", async () => {
    mocks.findUnique.mockResolvedValue({ id: MEDIA, barbershopId: OTHER_SHOP });
    await expect(new PostMediaController().remove(request({ params: { id: MEDIA } }), reply())).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.deleteImageAsset).not.toHaveBeenCalled();
  });
});

describe("PostMediaController upload integrity", () => {
  it.each([true, false])("filters both public and private library listings (%s)", async inGallery => {
    await new PostMediaController().list(request({ query: { barbershopId: SHOP, inGallery: String(inGallery) } }), reply());
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { barbershopId: SHOP, inGallery } }));
  });
  it("stores an explicitly selected gallery photo and enforces the shop limit", async () => {
    const file = imageParts(await png(32, 32))()[0];
    const parts = () => [file, { type: "field", fieldname: "inGallery", value: "true" }];
    const upload = () => new PostMediaController().upload(request({ params: { barbershopId: SHOP }, parts }), reply());
    await upload();
    expect(mocks.lock).toHaveBeenCalled();
    expect(mocks.galleryCount).toHaveBeenCalledWith({ where: { barbershopId: SHOP, inGallery: true } });
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ inGallery: true }) }));
    mocks.galleryCount.mockResolvedValue(30);
    await expect(upload()).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.deleteObject).toHaveBeenCalledWith("posts/photo.png");
  });
  it.each([[32, 16], [16, 32]])("accepts a real %sx%s image without imposing cover aspect ratio", async (width, height) => {
    const buffer = await png(width, height);
    const response = reply();
    await new PostMediaController().upload(request({ params: { barbershopId: SHOP }, parts: imageParts(buffer) }), response);
    const normalized = mocks.uploadBuffer.mock.calls[0][2] as Buffer;
    const metadata = await sharp(normalized).metadata();
    expect(metadata.width).toBe(width);
    expect(metadata.height).toBe(height);
    expect(metadata.exif).toBeUndefined();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ inGallery: false }) }));
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ barbershopId: SHOP, uploadedById: USER, mimeType: "image/png", size: normalized.byteLength }) }));
    expect(response.status).toHaveBeenCalledWith(201);
  });
  it("rejects a fake PNG that has valid magic bytes but cannot be decoded", async () => {
    const corrupt = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00]);
    await expect(new PostMediaController().upload(request({ params: { barbershopId: SHOP }, parts: imageParts(corrupt) }), reply())).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.uploadBuffer).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("reports multipart size errors as a useful 413", async () => {
    const parts = () => { throw Object.assign(new Error("too large"), { code: "FST_REQ_FILE_TOO_LARGE" }); };
    await expect(new PostMediaController().upload(request({ params: { barbershopId: SHOP }, parts }), reply())).rejects.toMatchObject({ statusCode: 413, message: expect.stringContaining("5 MB") });
  });
  it("rejects a truncated file instead of storing a partial image", async () => {
    const buffer = await png(16, 16);
    await expect(new PostMediaController().upload(request({ params: { barbershopId: SHOP }, parts: imageParts(buffer, "image/png", true) }), reply())).rejects.toMatchObject({ statusCode: 413 });
    expect(mocks.uploadBuffer).not.toHaveBeenCalled();
  });
  it("rejects unsupported types", async () => {
    await expect(new PostMediaController().upload(request({ params: { barbershopId: SHOP }, parts: imageParts(Buffer.from("svg"), "image/svg+xml") }), reply())).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.uploadBuffer).not.toHaveBeenCalled();
  });
  it("cleans up a newly uploaded asset if saving its media record fails", async () => {
    const error = new Error("database unavailable");
    mocks.create.mockRejectedValue(error);
    await expect(new PostMediaController().upload(request({ params: { barbershopId: SHOP }, parts: imageParts(await png(16, 16)) }), reply())).rejects.toBe(error);
    expect(mocks.deleteObject).toHaveBeenCalledWith("posts/photo.png");
  });
  it("keeps the library image when referenced by a draft or scheduled post", async () => {
    mocks.count.mockResolvedValue(1);
    await expect(new PostMediaController().remove(request({ params: { id: MEDIA } }), reply())).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.deleteImageAsset).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
  it("removes an unused image only after checking ownership and references", async () => {
    const response = reply();
    await new PostMediaController().remove(request({ params: { id: MEDIA } }), response);
    expect(mocks.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ OR: [{ primaryMediaId: MEDIA }, { secondaryMediaId: MEDIA }] }) }));
    expect(mocks.deleteImageAsset).toHaveBeenCalledWith(expect.objectContaining({ publicUrl: "https://storage.example/photo.png", context: "PostMediaRemove" }));
    expect(mocks.remove).toHaveBeenCalledWith({ where: { id: MEDIA } });
    expect(response.send).toHaveBeenCalledWith({ success: true });
  });
});
