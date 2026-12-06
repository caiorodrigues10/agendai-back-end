import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DemoShowcaseCloudinaryStorage } from "./demoShowcaseCloudinaryStorage";

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  end: vi.fn(),
  config: vi.fn(),
  apiResource: vi.fn(),
}));

vi.mock("cloudinary", () => ({
  v2: {
    config: mocks.config,
    uploader: { upload_stream: mocks.upload },
    api: { resource: mocks.apiResource },
  },
}));

describe("DemoShowcaseCloudinaryStorage", () => {
  beforeEach(() => {
    process.env.CLOUDINARY_CLOUD_NAME = "cloud-demo";
    process.env.CLOUDINARY_API_KEY = "key-demo";
    process.env.CLOUDINARY_API_SECRET = "secret-demo";
  });

  afterEach(() => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
    vi.unstubAllGlobals();
  });

  it("lista assets privados por prefixo com paginação", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          resources: [
            { public_id: "agendaja/loja/reference-images/d1a0b030-1" },
            { public_id: "fora-do-prefixo" },
          ],
          next_cursor: "cursor-2",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          resources: [{ public_id: "agendaja/loja/reference-images/d1a0b030-2" }],
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const ids = await new DemoShowcaseCloudinaryStorage().listPrivateObjectIds(
      "agendaja/loja/reference-images/d1a0b030-",
    );

    expect(ids).toEqual([
      "agendaja/loja/reference-images/d1a0b030-1",
      "agendaja/loja/reference-images/d1a0b030-2",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "prefix=agendaja%2Floja%2Freference-images%2Fd1a0b030-",
    );
    expect(String(fetchMock.mock.calls[1][0])).toContain("next_cursor=cursor-2");
    const expectedAuth = `Basic ${Buffer.from("key-demo:secret-demo").toString("base64")}`;
    expect(fetchMock.mock.calls[0][1]).toEqual({
      headers: { authorization: expectedAuth },
    });
    expect(fetchMock.mock.calls[1][1]).toEqual({
      headers: { authorization: expectedAuth },
    });
  });

  it("falha legível quando a Admin API recusa a listagem", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ error: { message: "Invalid API key" } }),
      }),
    );

    await expect(
      new DemoShowcaseCloudinaryStorage().listPrivateObjectIds("agendaja/loja/"),
    ).rejects.toThrow("Admin API 401: Invalid API key");
  });

  it("lista exige as credenciais Cloudinary no ambiente", async () => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;

    await expect(
      new DemoShowcaseCloudinaryStorage().listPrivateObjectIds("agendaja/loja/"),
    ).rejects.toThrow("Credenciais Cloudinary incompletas");
  });

  it("consulta metadados do asset privado já existente", async () => {
    mocks.apiResource.mockResolvedValue({ width: 516, height: 640, bytes: 36418 });

    const info = await new DemoShowcaseCloudinaryStorage().getPrivateObjectInfo(
      "agendaja/loja/reference-images/abc",
    );

    expect(mocks.apiResource).toHaveBeenCalledWith(
      "agendaja/loja/reference-images/abc",
      expect.objectContaining({ resource_type: "image", type: "authenticated" }),
    );
    expect(info).toEqual({ width: 516, height: 640, bytes: 36418 });
  });

  it("asset inexistente ou falha do provedor resulta em null", async () => {
    mocks.apiResource.mockRejectedValueOnce({ error: { http_code: 404 } });
    expect(
      await new DemoShowcaseCloudinaryStorage().getPrivateObjectInfo(
        "agendaja/loja/reference-images/404",
      ),
    ).toBeNull();

    mocks.apiResource.mockRejectedValueOnce(new Error("rede indisponível"));
    expect(
      await new DemoShowcaseCloudinaryStorage().getPrivateObjectInfo(
        "agendaja/loja/reference-images/erro",
      ),
    ).toBeNull();
  });

  it("upload usa o provider de produção e acrescenta dimensões do Cloudinary", async () => {
    mocks.upload.mockImplementation((_options, callback) => {
      callback(null, {
        public_id: "agendaja/loja/reference-images/abc",
        bytes: 4096,
        width: 1080,
        height: 1350,
      });
      return { end: mocks.end };
    });
    mocks.apiResource.mockResolvedValue({ width: 1080, height: 1350, bytes: 4096 });

    const result = await new DemoShowcaseCloudinaryStorage().uploadPrivateBuffer({
      folder: "agendaja/loja/reference-images",
      publicId: "agendaja/loja/reference-images/abc",
      buffer: Buffer.from("bytes-opacos"),
      mimeType: "image/jpeg",
    });

    expect(mocks.upload).toHaveBeenCalledWith(
      expect.objectContaining({
        public_id: "agendaja/loja/reference-images/abc",
        resource_type: "image",
        type: "authenticated",
        access_mode: "authenticated",
        overwrite: false,
      }),
      expect.any(Function),
    );
    expect(result).toEqual({
      publicId: "agendaja/loja/reference-images/abc",
      bytes: 4096,
      width: 1080,
      height: 1350,
    });
  });

  it("upload continua bem-sucedido quando os metadados não podem ser lidos", async () => {
    mocks.upload.mockImplementation((_options, callback) => {
      callback(null, {
        public_id: "agendaja/loja/reference-images/abc",
        bytes: 4096,
      });
      return { end: mocks.end };
    });
    mocks.apiResource.mockRejectedValue(new Error("rede indisponível"));

    const result = await new DemoShowcaseCloudinaryStorage().uploadPrivateBuffer({
      folder: "agendaja/loja/reference-images",
      publicId: "agendaja/loja/reference-images/abc",
      buffer: Buffer.from("bytes-opacos"),
      mimeType: "image/jpeg",
    });

    expect(result).toEqual({
      publicId: "agendaja/loja/reference-images/abc",
      bytes: 4096,
    });
    expect(result.width).toBeUndefined();
    expect(result.height).toBeUndefined();
  });
});
