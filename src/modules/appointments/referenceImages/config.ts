import { env } from "@/config/env";

/**
 * Configuração runtime do módulo de imagens de referência.
 *
 * Lê `process.env` a cada chamada (o `env` do boot é congelado) — assim os
 * testes conseguem ajustar retenção/TTL sem reiniciar o processo, do mesmo
 * jeito que `isPostsEnabled()` faz com a flag de Posts.
 *
 * Os valores passam pela validação do `env.ts` no boot (fail fast em
 * produção); aqui só há o fallback seguro para quem chama fora do boot.
 */
export interface ReferenceImagesSettings {
  /** Dias entre a conclusão do atendimento e a remoção da imagem. */
  retentionDays: number;
  /** Tempo que uma imagem PENDING (órfã) sobrevive antes da limpeza. */
  orphanTtlHours: number;
  /** Validade da URL assinada de leitura. */
  signedUrlTtlSeconds: number;
}

function readInt(
  raw: string | undefined,
  fallback: number
): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function getReferenceImagesSettings(): ReferenceImagesSettings {
  return {
    retentionDays: readInt(
      process.env.REFERENCE_IMAGES_RETENTION_DAYS,
      env.referenceImages.retentionDays
    ),
    orphanTtlHours: readInt(
      process.env.REFERENCE_IMAGES_ORPHAN_TTL_HOURS,
      env.referenceImages.orphanTtlHours
    ),
    signedUrlTtlSeconds: readInt(
      process.env.REFERENCE_IMAGES_SIGNED_URL_TTL_SECONDS,
      env.referenceImages.signedUrlTtlSeconds
    ),
  };
}
