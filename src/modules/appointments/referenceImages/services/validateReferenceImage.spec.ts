import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { AppError } from "@/shared/errors/AppError";
import { validateReferenceImage } from "./validateReferenceImage";

async function jpegBuffer(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 120, b: 40 },
    },
  })
    .jpeg()
    .toBuffer();
}

async function pngBuffer(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 10, g: 120, b: 90, alpha: 0.5 },
    },
  })
    .png()
    .toBuffer();
}

async function webpBuffer(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 20, g: 20, b: 200 },
    },
  })
    .webp()
    .toBuffer();
}

describe("validateReferenceImage", () => {
  it("aceita JPEG, PNG e WebP e devolve dimensões/bytes", async () => {
    const jpeg = await validateReferenceImage({
      buffer: await jpegBuffer(800, 600),
      declaredMimeType: "image/jpeg",
    });
    expect(jpeg.format).toBe("jpeg");
    expect(jpeg.mimeType).toBe("image/jpeg");
    expect(jpeg.width).toBe(800);
    expect(jpeg.height).toBe(600);
    expect(jpeg.bytes).toBeGreaterThan(0);

    const png = await validateReferenceImage({
      buffer: await pngBuffer(320, 240),
      declaredMimeType: "image/png",
    });
    expect(png.format).toBe("png");

    const webp = await validateReferenceImage({
      buffer: await webpBuffer(100, 100),
      declaredMimeType: "image/webp",
    });
    expect(webp.format).toBe("webp");
  });

  it("recusa mime type fora da lista", async () => {
    await expect(
      validateReferenceImage({
        buffer: await jpegBuffer(10, 10),
        declaredMimeType: "image/gif",
      })
    ).rejects.toThrowError(AppError);
  });

  it("recusa HEIC com mensagem clara (não há conversão no pipeline)", async () => {
    try {
      await validateReferenceImage({
        buffer: Buffer.from([0x00, 0x00, 0x00, 0x18]),
        declaredMimeType: "image/heic",
      });
      throw new Error("deveria ter lançado");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(400);
      expect((err as AppError).message).toMatch(/HEIC não é aceito/i);
      expect((err as AppError).code).toBe("REFERENCE_IMAGE_UNSUPPORTED_FORMAT");
    }
  });

  it("recusa conteúdo que não bate com o mime declarado (magic bytes)", async () => {
    // PNG declarado como JPEG → magic bytes não casam.
    const png = await pngBuffer(50, 50);
    await expect(
      validateReferenceImage({ buffer: png, declaredMimeType: "image/jpeg" })
    ).rejects.toThrowError(/não corresponde/i);
  });

  it("recusa arquivo vazio", async () => {
    await expect(
      validateReferenceImage({ buffer: Buffer.alloc(0), declaredMimeType: "image/png" })
    ).rejects.toThrowError(/vazio/i);
  });

  it("recusa arquivo acima de 5 MB com 413 (antes do decode)", async () => {
    const big = Buffer.alloc(5 * 1024 * 1024 + 1);
    // cabeçalho PNG válido para não falhar antes no magic bytes
    Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(big, 0);
    try {
      await validateReferenceImage({ buffer: big, declaredMimeType: "image/png" });
      throw new Error("deveria ter lançado");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(413);
    }
  });

  it("recusa dimensões acima de 6000 px por lado", async () => {
    const huge = await sharp({
      create: {
        width: 6001,
        height: 10,
        channels: 3,
        background: { r: 0, g: 0, b: 0 },
      },
    })
      .jpeg({ quality: 40 })
      .toBuffer();

    try {
      await validateReferenceImage({
        buffer: huge,
        declaredMimeType: "image/jpeg",
      });
      throw new Error("deveria ter lançado");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe("REFERENCE_IMAGE_DIMENSIONS_TOO_LARGE");
    }
  });

  it("remove EXIF/GPS do arquivo gravado", async () => {
    const base = await jpegBuffer(200, 200);
    const withExif = await sharp(base)
      .withMetadata({
        exif: {
          IFD0: { Copyright: "GPS", Artist: "teste" },
          IFD2: { GPSLatitude: "23/1 30/1 0/1", GPSLongitude: "46/1 36/1 0/1" },
        },
      })
      .jpeg()
      .toBuffer();

    const before = await sharp(withExif).metadata();
    expect(before.exif).toBeDefined();

    const result = await validateReferenceImage({
      buffer: withExif,
      declaredMimeType: "image/jpeg",
    });

    const after = await sharp(result.buffer).metadata();
    expect(after.exif).toBeUndefined();
    expect(after.orientation).toBeUndefined();
  });

  it("recusa arquivo corrompido (decode seguro)", async () => {
    const fake = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.from("isso não é uma imagem"),
    ]);
    await expect(
      validateReferenceImage({ buffer: fake, declaredMimeType: "image/jpeg" })
    ).rejects.toThrowError(AppError);
  });
});
