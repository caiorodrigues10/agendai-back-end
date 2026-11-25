/**
 * Política única do gerador de designs.
 *
 * A mesma função decide o que o catálogo oferece e o que o controller aceita
 * em prévia/create/update. O segmento vem do banco (nunca do cliente) e o
 * gate de publicidade vem do config `advertisingRestricted`.
 */
import { getLayout } from "./layouts";
import type { DesignCommercialBlock, DesignSegment, DesignSpec } from "./spec";

export type DesignPolicy = {
  advertisingRestricted?: boolean;
};

/** Blocos comerciais que uma design pode exibir (metadado + fallback da família). */
export function commercialBlocksForDesign(
  design: DesignSpec,
  advertisingRestricted = false,
): DesignCommercialBlock[] {
  const blocks = design.commercialBlocks ?? getLayout(design.layoutId).commercialBlocks;
  if (!advertisingRestricted) return [...blocks];
  // Em contexto restrito, somente a lista de serviços/áreas permanece. Os
  // preços são removidos pelo gate; os demais blocos comerciais somem.
  return blocks.filter((block) => block === "services");
}

/** O design pertence ao segmento e respeita o gate de publicidade? */
export function isDesignAllowedForSegment(
  design: DesignSpec,
  segment: DesignSegment,
  policy: DesignPolicy = {}
): boolean {
  if (!design.segments.includes(segment)) return false;
  if (design.status !== "active") return false;
  if (policy.advertisingRestricted === true && design.promotional === true) {
    return false;
  }
  return true;
}

/** Motivo estável para logs/400 — sem revelar dados do config. */
export function designPolicyReason(
  design: DesignSpec,
  segment: DesignSegment,
  policy: DesignPolicy = {}
): "allowed" | "segment" | "status" | "advertising" {
  if (!design.segments.includes(segment)) return "segment";
  if (design.status !== "active") return "status";
  if (policy.advertisingRestricted === true && design.promotional === true) {
    return "advertising";
  }
  return "allowed";
}
