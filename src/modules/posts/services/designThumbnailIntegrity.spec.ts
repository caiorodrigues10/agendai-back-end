/// <reference types="vitest/globals" />
/**
 * Integridade do catálogo de miniaturas — o teste falha se catálogo, manifesto
 * e arquivos em disco divergirem (arquivo ausente, hash do nome diferente do
 * conteúdo, manifesto com entrada órfã ou arquivo não listado).
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyDesignThumbnailIntegrity } from "./designThumbnailIntegrity";
import { DESIGN_THUMBNAIL_MANIFEST } from "./designThumbnails";

describe("integridade catálogo ↔ manifesto ↔ miniaturas", () => {
  it("não há divergência entre catálogo, manifesto e arquivos", () => {
    const report = verifyDesignThumbnailIntegrity();

    expect(report.designs).toBe(322);
    expect(report.referenced).toBe(322);
    expect(report.manifestEntries).toBe(322);
    expect(report.missingThumbnail, "designs sem miniatura").toEqual([]);
    expect(report.missingFiles, "arquivos ausentes no disco").toEqual([]);
    expect(report.hashMismatches, "hash do nome ≠ conteúdo").toEqual([]);
    expect(report.manifestOnly, "entradas sem design no catálogo").toEqual([]);
    expect(report.catalogOnly, "designs sem entrada no manifesto").toEqual([]);
    expect(report.orphanFiles, "arquivos órfãos no diretório").toEqual([]);
    expect(report.duplicateEntries, "identidades duplicadas").toEqual([]);
    expect(report.conflictingFiles, "filenames conflitantes").toEqual([]);
    expect(report.catalogDuplicates, "identidades duplicadas no catálogo").toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("preserva byte a byte o prefixo append-only das 230 miniaturas legadas", () => {
    const legacyPrefix = {
      generatedAt: DESIGN_THUMBNAIL_MANIFEST.generatedAt,
      thumbnails: DESIGN_THUMBNAIL_MANIFEST.thumbnails.slice(0, 230),
    };
    const canonical = `${JSON.stringify(legacyPrefix, null, 2)}\n`;

    expect(canonical).toHaveLength(79_286);
    expect(createHash("sha256").update(canonical).digest("hex")).toBe(
      "886bb5aec9daeaaee9dcf57a65c99bf8464b5475fd53e4aad2d8606340869db6"
    );
  });
});
