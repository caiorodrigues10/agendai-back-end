/// <reference types="vitest/globals" />
/** Manifesto e arquivos das miniaturas estáticas — validação por metadados/hash. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  DESIGN_THUMBNAIL_MANIFEST,
  designThumbnailEntry,
  designThumbnailUrl,
  loadDesignThumbnail,
} from "./designThumbnails";

const ASSET_DIR = path.join(
  process.cwd(),
  "src/modules/posts/templates/assets/thumbnails"
);

describe("miniaturas estáticas de designs", () => {
  it("manifesto cobre os 322 designs com arquivos hash-imutáveis", () => {
    expect(DESIGN_THUMBNAIL_MANIFEST.thumbnails).toHaveLength(322);
    expect(
      new Set(DESIGN_THUMBNAIL_MANIFEST.thumbnails.map((entry) => entry.designKey)).size
    ).toBe(322);
    for (const entry of DESIGN_THUMBNAIL_MANIFEST.thumbnails) {
      expect(entry.file).toMatch(/^[0-9a-f]{64}\.jpg$/);
      expect(entry.file.slice(0, 64)).toBe(entry.sha256);
      expect(entry.width).toBe(320);
      expect(entry.height).toBe(400);
      expect(entry.bytes).toBeGreaterThan(0);
    }
  });

  it("cada arquivo existe, tem 320×400 e o SHA-256 do nome", async () => {
    for (const entry of DESIGN_THUMBNAIL_MANIFEST.thumbnails) {
      const file = path.join(ASSET_DIR, entry.file);
      expect(existsSync(file), entry.file).toBe(true);
      const buffer = readFileSync(file);
      expect(buffer.length, entry.file).toBe(entry.bytes);
      expect(createHash("sha256").update(buffer).digest("hex"), entry.file).toBe(entry.sha256);
      const metadata = await sharp(buffer).metadata();
      expect(metadata.format, entry.file).toBe("jpeg");
      expect(metadata.width, entry.file).toBe(320);
      expect(metadata.height, entry.file).toBe(400);
    }
  });

  it("resolução por design e por hash rejeita entradas desconhecidas", () => {
    const entry = DESIGN_THUMBNAIL_MANIFEST.thumbnails[0];
    expect(designThumbnailUrl(entry.designKey)).toBe(
      `/api/posts/design-thumbnails/${entry.file}`
    );
    expect(designThumbnailUrl(entry.designKey, entry.version)).toBe(
      `/api/posts/design-thumbnails/${entry.file}`
    );
    expect(designThumbnailEntry(entry.designKey, entry.version)?.sha256).toBe(entry.sha256);
    expect(designThumbnailEntry(entry.designKey, entry.version + 1)).toBeUndefined();
    expect(loadDesignThumbnail(entry.file)?.entry.designKey).toBe(entry.designKey);
    expect(loadDesignThumbnail("nao-existe.jpg")).toBeNull();
    expect(loadDesignThumbnail("../catalog.generated.json")).toBeNull();
  });
});
