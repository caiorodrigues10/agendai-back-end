import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import manifestJson from "../templates/_design/thumbnails/manifest.json";
import {
  designThumbnailIdentity,
  parseDesignThumbnailManifest,
  type DesignThumbnailEntry,
  type DesignThumbnailManifest,
} from "./designThumbnailManifest";

export type {
  DesignThumbnailEntry,
  DesignThumbnailManifest,
} from "./designThumbnailManifest";

const manifest = parseDesignThumbnailManifest(manifestJson);
const byDesignVersion = new Map(
  manifest.thumbnails.map((entry) => [designThumbnailIdentity(entry), entry])
);
const byFile = new Map(manifest.thumbnails.map((entry) => [entry.file, entry]));
const latestByDesignKey = new Map<string, DesignThumbnailEntry>();

for (const entry of manifest.thumbnails) {
  const current = latestByDesignKey.get(entry.designKey);
  if (!current || entry.version > current.version) {
    latestByDesignKey.set(entry.designKey, entry);
  }
}

export const DESIGN_THUMBNAIL_MANIFEST: DesignThumbnailManifest = manifest;

function findThumbnailEntry(
  designKey: string,
  version?: number
): DesignThumbnailEntry | undefined {
  if (version !== undefined) {
    return byDesignVersion.get(designThumbnailIdentity({ designKey, version }));
  }
  return latestByDesignKey.get(designKey);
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
  const entry = byFile.get(file);
  if (!entry) return null;

  const candidates = [
    path.join(process.cwd(), "src/modules/posts/templates/assets/thumbnails", file),
    path.join(process.cwd(), "dist/modules/posts/templates/assets/thumbnails", file),
  ];
  const resolved = candidates.find((candidate) => existsSync(candidate));
  if (!resolved) return null;

  try {
    const buffer = readFileSync(resolved);
    if (buffer.length !== entry.bytes) return null;
    const digest = createHash("sha256").update(buffer).digest("hex");
    if (digest !== entry.sha256 || file !== `${entry.sha256}.jpg`) return null;
    return { buffer, entry };
  } catch {
    // Um arquivo ilegível ou alterado não pode ser servido como miniatura
    // imutável: a rota falha fechada em vez de devolver bytes não verificados.
    return null;
  }
}
