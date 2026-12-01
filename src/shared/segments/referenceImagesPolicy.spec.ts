import { describe, expect, it } from "vitest";
import type { BusinessSegment } from "@prisma/client";
import { ALL_SEGMENTS } from "./index";
import { AppError } from "@/shared/errors/AppError";
import {
  buildReferenceImagesConfig,
  getReferenceImagesPolicy,
  isReferenceImagesAvailableForSegment,
  REFERENCE_IMAGES_LIMITS,
  REFERENCE_IMAGES_NOT_AVAILABLE_CODE,
  REFERENCE_IMAGES_PRIVACY_NOTICE,
  REFERENCE_IMAGES_SEGMENT_POLICY,
  referenceImagesSegmentLabel,
  resolveReferenceImagesEnabled,
  assertReferenceImagesAvailable,
} from "./referenceImagesPolicy";

/**
 * Segmentos que recebem imagens de referência por padrão.
 *
 * A lista é explícita de propósito: o requisito do produto é "ON por padrão
 * para os segmentos em que a referência visual faz sentido e OFF para todos
 * os outros" — a tabela abaixo é a verdade, e o teste garante que nenhum
 * segmento fica de fora.
 */
const SEGMENTS_ON: BusinessSegment[] = [
  "BARBERSHOP",
  "HAIR_SALON",
  "NAIL_STUDIO",
  "LASH_BROW_STUDIO",
  "BEAUTY_STUDIO",
  "AESTHETICS",
  "SPA",
  "MAKEUP_STUDIO",
  "PETSHOP",
  "VETERINARY",
  "CAR_WASH",
  "PHOTO_STUDIO",
  "TATTOO_PIERCING",
  "TECH_SUPPORT",
];

/** Segmentos OFF (jurídico/saúde e os que não se encaixam). */
const SEGMENTS_OFF: BusinessSegment[] = [
  "AUTO_REPAIR",
  "COACHING",
  "PRIVATE_CLASSES",
  "HOME_SERVICES",
  "PHYSIOTHERAPY",
  "NUTRITION",
  "PSYCHOTHERAPY",
  "LAW_FIRM",
  "OTHER",
];

describe("referenceImagesPolicy", () => {
  it("cobre TODOS os 23 segmentos do enum BusinessSegment", () => {
    expect(ALL_SEGMENTS).toHaveLength(23);
    expect(Object.keys(REFERENCE_IMAGES_SEGMENT_POLICY).sort()).toEqual(
      [...ALL_SEGMENTS].sort()
    );
  });

  it("liga exatamente os segmentos previstos e desliga os demais", () => {
    const on = ALL_SEGMENTS.filter((segment) =>
      isReferenceImagesAvailableForSegment(segment)
    );
    const off = ALL_SEGMENTS.filter(
      (segment) => !isReferenceImagesAvailableForSegment(segment)
    );

    expect(on.sort()).toEqual([...SEGMENTS_ON].sort());
    expect(off.sort()).toEqual([...SEGMENTS_OFF].sort());
  });

  it("mantém jurídico e saúde sempre desligados", () => {
    for (const segment of [
      "LAW_FIRM",
      "PSYCHOTHERAPY",
      "PHYSIOTHERAPY",
      "NUTRITION",
    ] as BusinessSegment[]) {
      expect(isReferenceImagesAvailableForSegment(segment)).toBe(false);
    }
  });

  it("usa o rótulo do próprio segmento (nada genérico inventado)", () => {
    for (const segment of ALL_SEGMENTS) {
      const policy = getReferenceImagesPolicy(segment);
      const segmentLabel = referenceImagesSegmentLabel(segment);

      expect(segmentLabel).not.toBe("");
      expect(policy.label.length).toBeGreaterThan(0);
      // O rótulo do bloco não pode ser o rótulo genérico "Referências" nos
      // segmentos ligados — ele precisa carregar o contexto do segmento.
      if (isReferenceImagesAvailableForSegment(segment)) {
        expect(policy.label).not.toBe("Referências");
      }
    }
  });

  it("o rótulo do segmento vem da config central (fonte única)", () => {
    expect(referenceImagesSegmentLabel("NAIL_STUDIO")).toBe("Manicure e nails");
    expect(referenceImagesSegmentLabel("BARBERSHOP")).toBe("Barbearia");
    expect(referenceImagesSegmentLabel("PETSHOP")).toBe("Petshop");
  });

  it("herda o padrão do segmento quando o dono não decide (null)", () => {
    expect(resolveReferenceImagesEnabled("NAIL_STUDIO", null)).toBe(true);
    expect(resolveReferenceImagesEnabled("LAW_FIRM", null)).toBe(false);
    expect(resolveReferenceImagesEnabled(null, null)).toBe(false);
  });

  it("respeita a decisão explícita do dono", () => {
    expect(resolveReferenceImagesEnabled("NAIL_STUDIO", false)).toBe(false);
    expect(resolveReferenceImagesEnabled("LAW_FIRM", false)).toBe(false);
  });

  it("recusa com 403 REFERENCE_IMAGES_NOT_AVAILABLE quando o salão não aceita", () => {
    expect(() => assertReferenceImagesAvailable("LAW_FIRM", null)).toThrowError(
      AppError
    );
    try {
      assertReferenceImagesAvailable("PSYCHOTHERAPY", null);
      throw new Error("deveria ter lançado");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(403);
      expect((err as AppError).code).toBe(REFERENCE_IMAGES_NOT_AVAILABLE_CODE);
    }
  });

  it("libera quando o segmento aceita e o dono não desligou", () => {
    expect(() =>
      assertReferenceImagesAvailable("NAIL_STUDIO", null)
    ).not.toThrow();
    expect(() =>
      assertReferenceImagesAvailable("NAIL_STUDIO", true)
    ).not.toThrow();
  });

  it("monta a config pública com rótulo, limites e aviso de privacidade", () => {
    const config = buildReferenceImagesConfig("NAIL_STUDIO", null);
    expect(config.enabled).toBe(true);
    expect(config.segmentLabel).toBe("Manicure e nails");
    expect(config.maxImages).toBe(5);
    expect(config.maxBytes).toBe(5 * 1024 * 1024);
    expect(config.maxCaptionLength).toBe(140);
    expect(config.maxDimension).toBe(6000);
    expect(config.privacyNotice).toBe(REFERENCE_IMAGES_PRIVACY_NOTICE);
    expect(config.privacyNotice).toBe(
      "As imagens são vistas só pelo salão e apagadas depois do atendimento."
    );
    expect(config.heicSupported).toBe(false);
    expect(config.allowedMimeTypes).toEqual([
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);
  });

  it("a config pública fica desligada para segmento sensível", () => {
    const config = buildReferenceImagesConfig("LAW_FIRM", null);
    expect(config.enabled).toBe(false);
  });

  it("limites batem com a constante única", () => {
    expect(REFERENCE_IMAGES_LIMITS.maxImages).toBe(5);
    expect(REFERENCE_IMAGES_LIMITS.maxBytes).toBe(5 * 1024 * 1024);
    expect(REFERENCE_IMAGES_LIMITS.maxCaptionLength).toBe(140);
    expect(REFERENCE_IMAGES_LIMITS.maxDimension).toBe(6000);
  });
});
