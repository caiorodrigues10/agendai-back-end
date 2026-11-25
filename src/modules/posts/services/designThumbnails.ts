import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import manifestJson from "../templates/_design/thumbnails/manifest.json";

export type DesignThumbnailEntry = {
  designKey: string;
  version: number;
  segment: string;
  file: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
};

type ThumbnailManifest = { thumbnails: DesignThumbnailEntry[] };

const manifest = manifestJson as ThumbnailManifest;
const byDesignVersion = new Map(
  manifest.thumbnails.map((entry) => [`${entry.designKey}@${entry.version}`, entry])
);

export const DESIGN_THUMBNAIL_MANIFEST = manifest;

function findThumbnailEntry(
  designKey: string,
  version?: number
): DesignThumbnailEntry | undefined {
  if (version !== undefined) return byDesignVersion.get(`${designKey}@${version}`);
  return manifest.thumbnails
    .filter((entry) => entry.designKey === designKey)
    .sort((a, b) => b.version - a.version)[0];
}

/** URL estável da miniatura de um design (o hash fica no próprio arquivo). */
export function designThumbnailUrl(designKey: string, version?: number): string | null {
  const entry = findThumbnailEntry(designKey, version);
  return entry ? `/api/posts/design-thumbnails/${entry.file}` : null;
}

/** Entrada do manifesto por design e versão. */
export function designThumbnailEntry(
  designKey: string,
  version?: number
): DesignThumbnailEntry | undefined {
  return findThumbnailEntry(designKey, version);
}

/** Resolve e valida o arquivo imutável pedido pela URL. */
export function loadDesignThumbnail(file: string): {
  buffer: Buffer;
  entry: DesignThumbnailEntry;
} | null {
  if (!/^[0-9a-f]{64}\.jpg$/.test(file)) return null;
  const entry = manifest.thumbnails.find((candidate) => candidate.file === file);
  if (!entry) return null;
  const candidates = [
    path.join(process.cwd(), "src/modules/posts/templates/assets/thumbnails", file),
    path.join(process.cwd(), "dist/modules/posts/templates/assets/thumbnails", file),
  ];
  const resolved = candidates.find((candidate) => existsSync(candidate));
  if (!resolved) return null;
  return { buffer: readFileSync(resolved), entry };
}
