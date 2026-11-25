/// <reference types="vitest/globals" />
/**
 * Integridade do catálogo de miniaturas — o teste falha se catálogo, manifesto
 * e arquivos em disco divergirem (arquivo ausente, hash do nome diferente do
 * conteúdo, manifesto com entrada órfã ou arquivo não listado).
 */
import { describe, expect, it } from "vitest";
import { verifyDesignThumbnailIntegrity } from "./designThumbnailIntegrity";

describe("integridade catálogo ↔ manifesto ↔ miniaturas", () => {
  it("não há divergência entre catálogo, manifesto e arquivos", () => {
    const report = verifyDesignThumbnailIntegrity();

    expect(report.designs).toBe(230);
    expect(report.referenced).toBe(230);
    expect(report.missingThumbnail, "designs sem miniatura").toEqual([]);
    expect(report.missingFiles, "arquivos ausentes no disco").toEqual([]);
    expect(report.hashMismatches, "hash do nome ≠ conteúdo").toEqual([]);
    expect(report.manifestOnly, "entradas sem design no catálogo").toEqual([]);
    expect(report.catalogOnly, "designs sem entrada no manifesto").toEqual([]);
    expect(report.orphanFiles, "arquivos órfãos no diretório").toEqual([]);
    expect(report.ok).toBe(true);
  });
});
