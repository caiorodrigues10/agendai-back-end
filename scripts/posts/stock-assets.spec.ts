/// <reference types="vitest/globals" />
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  EXPECTED_STOCK_COUNT,
  EXPECTED_STOCK_FILES,
  EXPECTED_STOCK_KEYS,
  STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
  STOCK_ORIGIN,
  StockValidationError,
  inspectStockFiles,
  measureStockMosaic,
  serializeStockManifest,
  validateStockDirectory,
  writeCanonicalStockManifest,
} from "./stock-assets";

const BACKEND_ROOT = path.resolve(__dirname, "../..");
const CANONICAL_DIRECTORY = path.join(
  BACKEND_ROOT,
  "src/modules/posts/templates/assets/stocks/gen",
);
const LEGACY_DIRECTORY = path.join(
  BACKEND_ROOT,
  "src/modules/posts/templates/assets/stocks/_legacy",
);

let temporaryRoot = "";
let validDirectory = "";

async function fixtureJpeg(index: number): Promise<Buffer> {
  const red = (index * 3) % 256;
  const green = (index * 5) % 256;
  const blue = (index * 7) % 256;
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350">',
    `<rect width="1080" height="1350" fill="rgb(${red},${green},${blue})"/>`,
    "</svg>",
  ].join("");
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

async function mosaicJpeg(): Promise<Buffer> {
  const rectangles: string[] = [];
  for (let row = 0; row < Math.ceil(1350 / 32); row += 1) {
    for (let column = 0; column < Math.ceil(1080 / 32); column += 1) {
      const color = (row + column) % 2 === 0 ? "#000000" : "#ffffff";
      rectangles.push(
        `<rect x="${column * 32}" y="${row * 32}" width="32" height="32" fill="${color}"/>`,
      );
    }
  }
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350">',
    ...rectangles,
    "</svg>",
  ].join("");
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

function cloneValidDirectory(name: string): string {
  const directory = path.join(temporaryRoot, name);
  cpSync(validDirectory, directory, { recursive: true });
  return directory;
}

describe("validador do stock de apoio", () => {
  beforeAll(async () => {
    temporaryRoot = mkdtempSync(path.join(tmpdir(), "agendai-stock-validator-"));
    validDirectory = path.join(temporaryRoot, "valid");
    mkdirSync(validDirectory);

    for (const [index, key] of EXPECTED_STOCK_KEYS.entries()) {
      const file = EXPECTED_STOCK_FILES[key]!;
      writeFileSync(path.join(validDirectory, file), await fixtureJpeg(index));
    }
  });

  afterAll(() => {
    if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true });
  });

  it("aceita exatamente 69 JPEG e produz manifesto deterministico", async () => {
    const result = await inspectStockFiles(validDirectory);

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.uniqueSha256).toBe(EXPECTED_STOCK_COUNT);
    expect(result.manifest?.entries).toHaveLength(EXPECTED_STOCK_COUNT);
    expect(result.manifest?.entries.map((entry) => entry.name)).toEqual(
      EXPECTED_STOCK_KEYS.map((key) => EXPECTED_STOCK_FILES[key]),
    );
    expect(result.manifest?.entries.every((entry) => entry.origin === STOCK_ORIGIN)).toBe(true);
    expect(serializeStockManifest(result.manifest!)).toBe(
      serializeStockManifest(result.manifest!),
    );
  });

  it("falha fechado para arquivo ausente, inesperado ou JPEG invalido", async () => {
    const missing = cloneValidDirectory("missing");
    unlinkSync(path.join(missing, EXPECTED_STOCK_FILES["barbershop-a"]!));
    const missingResult = await inspectStockFiles(missing);
    expect(missingResult.ok).toBe(false);
    expect(missingResult.errors.join("\n")).toContain("barbershop-a.jpg");

    const unexpected = cloneValidDirectory("unexpected");
    writeFileSync(path.join(unexpected, "extra.jpg"), Buffer.from("extra"));
    const unexpectedResult = await inspectStockFiles(unexpected);
    expect(unexpectedResult.ok).toBe(false);
    expect(unexpectedResult.errors.join("\n")).toContain("extra.jpg");

    const invalid = cloneValidDirectory("invalid");
    writeFileSync(path.join(invalid, EXPECTED_STOCK_FILES["barbershop-a"]!), Buffer.from("not a jpeg"));
    const invalidResult = await inspectStockFiles(invalid);
    expect(invalidResult.ok).toBe(false);
    expect(invalidResult.errors.join("\n")).toContain("assinatura JPEG invalida");
  });

  it("rejeita bytes duplicados", async () => {
    const duplicate = cloneValidDirectory("duplicate");
    copyFileSync(
      path.join(duplicate, EXPECTED_STOCK_FILES["barbershop-a"]!),
      path.join(duplicate, EXPECTED_STOCK_FILES["barbershop-b"]!),
    );

    const result = await inspectStockFiles(duplicate);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("SHA-256 duplicado");
  });

  it("exige manifesto consistente e o reescreve sem alterar os JPEG", async () => {
    const directory = cloneValidDirectory("manifest");
    writeFileSync(
      path.join(directory, "manifest.json"),
      `${JSON.stringify({ version: 2, width: 1080, height: 1350, entries: [] }, null, 2)}\n`,
    );

    const before = await validateStockDirectory(directory);
    expect(before.ok).toBe(false);
    expect(before.manifestErrors.join("\n")).toContain("entradas");

    const imagePath = path.join(directory, EXPECTED_STOCK_FILES["barbershop-a"]!);
    const bytesBefore = readFileSync(imagePath);
    const shaBefore = createHash("sha256").update(bytesBefore).digest("hex");
    const manifest = await writeCanonicalStockManifest(directory);
    const bytesAfter = readFileSync(imagePath);
    const shaAfter = createHash("sha256").update(bytesAfter).digest("hex");

    expect(shaAfter).toBe(shaBefore);
    expect(bytesAfter.equals(bytesBefore)).toBe(true);
    expect(readFileSync(path.join(directory, "manifest.json"), "utf8")).toBe(
      serializeStockManifest(manifest),
    );
    expect((await validateStockDirectory(directory)).ok).toBe(true);
  });

  it("reprova SHA-256 divergente no manifesto", async () => {
    const directory = cloneValidDirectory("hash-divergence");
    const inspection = await inspectStockFiles(directory);
    expect(inspection.manifest).toBeDefined();
    const manifest = inspection.manifest!;
    manifest.entries[0]!.sha256 = "0".repeat(64);
    writeFileSync(path.join(directory, "manifest.json"), serializeStockManifest(manifest));

    const result = await validateStockDirectory(directory);
    expect(result.ok).toBe(false);
    expect(result.manifestErrors.join("\n")).toContain("sha256");
  });

  it("nao grava manifesto quando a validacao do arquivo falha", async () => {
    const directory = cloneValidDirectory("fail-closed");
    writeFileSync(path.join(directory, EXPECTED_STOCK_FILES["barbershop-a"]!), Buffer.alloc(0));

    await expect(writeCanonicalStockManifest(directory)).rejects.toBeInstanceOf(
      StockValidationError,
    );
    expect(() => readFileSync(path.join(directory, "manifest.json"))).toThrow();
  });

  it("reprova JPEG com dimensoes diferentes de 1080x1350", async () => {
    const directory = cloneValidDirectory("dimensions");
    const wrong = await sharp({
      create: { width: 640, height: 800, channels: 3, background: "#123456" },
    })
      .jpeg()
      .toBuffer();
    writeFileSync(path.join(directory, EXPECTED_STOCK_FILES["barbershop-a"]!), wrong);

    const result = await inspectStockFiles(directory);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("640x800");
  });

  it("reprova o mosaico quadriculado", async () => {
    const directory = cloneValidDirectory("mosaic");
    writeFileSync(
      path.join(directory, EXPECTED_STOCK_FILES["barbershop-a"]!),
      await mosaicJpeg(),
    );

    const measurement = await measureStockMosaic(
      readFileSync(path.join(directory, EXPECTED_STOCK_FILES["barbershop-a"]!)),
    );
    expect(measurement.ratio).toBeGreaterThan(STOCK_MOSAIC_MAX_NEIGHBOR_RATIO);

    const result = await inspectStockFiles(directory);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("mosaico detectado");
  });

  it("calibra o detector: pacote novo passa e todos os 69 legados falham", async () => {
    const current = await inspectStockFiles(CANONICAL_DIRECTORY);
    expect(current.errors).toEqual([]);
    for (const measurement of Object.values(current.mosaic.measurements)) {
      expect(measurement.ratio).toBeLessThanOrEqual(STOCK_MOSAIC_MAX_NEIGHBOR_RATIO);
    }

    const legacy = await inspectStockFiles(LEGACY_DIRECTORY);
    const legacyRatios = Object.values(legacy.mosaic.measurements).map(
      (measurement) => measurement.ratio,
    );
    expect(legacyRatios).toHaveLength(EXPECTED_STOCK_COUNT);
    for (const ratio of legacyRatios) {
      expect(ratio).toBeGreaterThan(STOCK_MOSAIC_MAX_NEIGHBOR_RATIO);
    }
  });
});
