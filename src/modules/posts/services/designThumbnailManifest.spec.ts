/// <reference types="vitest/globals" />
import { describe, expect, it } from "vitest";
import {
  DesignThumbnailManifestError,
  mergeDesignThumbnailManifest,
  parseDesignThumbnailManifest,
  serializeDesignThumbnailManifest,
  type DesignThumbnailEntry,
  type DesignThumbnailManifest,
} from "./designThumbnailManifest";

function entry(
  designKey: string,
  version: number,
  hashCharacter: string
): DesignThumbnailEntry {
  const sha256 = hashCharacter.repeat(64);
  return {
    designKey,
    version,
    segment: "BARBERSHOP",
    file: `${sha256}.jpg`,
    sha256,
    bytes: 123,
    width: 320,
    height: 400,
  };
}

function manifest(entries: DesignThumbnailEntry[]): DesignThumbnailManifest {
  return {
    generatedAt: "2026-11-25",
    thumbnails: entries,
  };
}

describe("manifesto acumulado de miniaturas", () => {
  it("preserva generatedAt, entradas e ordem ao mesclar novas versões", () => {
    const existing = manifest([
      entry("design-a", 1, "a"),
      entry("design-b", 1, "b"),
    ]);
    const addition = entry("design-a", 2, "c");

    const merged = mergeDesignThumbnailManifest(existing, [addition]);

    expect(merged.generatedAt).toBe("2026-11-25");
    expect(merged.thumbnails).toEqual([
      existing.thumbnails[0],
      existing.thumbnails[1],
      addition,
    ]);
    expect(existing.thumbnails).toHaveLength(2);
  });

  it("recusa identidade designKey@version duplicada", () => {
    const invalid = manifest([
      entry("design-a", 1, "a"),
      entry("design-a", 1, "b"),
    ]);

    expect(() => parseDesignThumbnailManifest(invalid)).toThrow(
      DesignThumbnailManifestError
    );
    expect(() => parseDesignThumbnailManifest(invalid)).toThrow(
      /identidade duplicada design-a@1/
    );
  });

  it("recusa o mesmo filename em identidades diferentes", () => {
    const invalid = manifest([
      entry("design-a", 1, "a"),
      entry("design-b", 1, "a"),
    ]);

    expect(() => parseDesignThumbnailManifest(invalid)).toThrow(
      /filename .* pertence a design-a@1, design-b@1/
    );
  });

  it("recusa mesclar identidade já existente", () => {
    const existing = manifest([entry("design-a", 1, "a")]);

    expect(() =>
      mergeDesignThumbnailManifest(existing, [entry("design-a", 1, "b")])
    ).toThrow(/identidade duplicada design-a@1/);
  });

  it("serializa de forma estável e com newline final", () => {
    const existing = manifest([entry("design-a", 1, "a")]);
    const serialized = serializeDesignThumbnailManifest(existing);

    expect(serialized).toBe(`${JSON.stringify(existing, null, 2)}\n`);
    expect(parseDesignThumbnailManifest(JSON.parse(serialized))).toEqual(existing);
  });
});
