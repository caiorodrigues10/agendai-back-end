/// <reference types="vitest/globals" />
/**
 * Logo do design (data.logoUrl / overrides.logo.src) — degradação segura:
 * host fora da allowlist ou falha de carga NUNCA quebram o render. O layout
 * cai para o monograma e o log estruturado carrega apenas host + motivo.
 */
import { describe, expect, it, vi } from "vitest";

const { mockLoggerWarn } = vi.hoisted(() => ({ mockLoggerWarn: vi.fn() }));
const { mockLoadSecureExternalImage } = vi.hoisted(() => ({ mockLoadSecureExternalImage: vi.fn() }));

vi.mock("@/shared/utils/logger", () => ({
  getModuleLogger: () => ({
    info: vi.fn(),
    warn: (...a: unknown[]) => mockLoggerWarn(...a),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock("@/shared/services/secureImageLoader", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/services/secureImageLoader")>();
  return {
    ...actual,
    loadSecureExternalImage: (...a: unknown[]) => mockLoadSecureExternalImage(...a),
  };
});

import { buildDesignSpec } from "./renderDesign";
import { SecureImageError } from "@/shared/services/secureImageLoader";

const BLOCKED_URL = "https://blocked.example/private/logo.png";

describe("logo do design fora da allowlist", () => {
  it("não quebra o build da spec: logo vira null e o log não vaza a URL", async () => {
    mockLoadSecureExternalImage.mockRejectedValue(
      new SecureImageError("Host de imagem não permitido: blocked.example", "host-not-allowed"),
    );

    const { spec } = await buildDesignSpec({
      designKey: "barbershop-ouro-escuro",
      segment: "BARBERSHOP",
      format: "portrait",
      data: {
        businessName: "Barbearia Central",
        headline: "Corte e barba",
        logoUrl: BLOCKED_URL,
      },
    });

    expect(spec).toBeDefined();
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    const [payload] = mockLoggerWarn.mock.calls[0] as [Record<string, unknown>, string];
    expect(payload).toMatchObject({
      source: "design-logo",
      host: "blocked.example",
      reason: "host-not-allowed",
    });
    expect(JSON.stringify(payload)).not.toContain(BLOCKED_URL);
    expect(JSON.stringify(payload)).not.toContain("/private/");
  });

  it("falha de carga (HTTP) também degrada para monograma", async () => {
    mockLoadSecureExternalImage.mockRejectedValue(
      new SecureImageError("Falha HTTP ao carregar a imagem", "http-error"),
    );

    const { spec } = await buildDesignSpec({
      designKey: "barbershop-ouro-escuro",
      segment: "BARBERSHOP",
      format: "portrait",
      data: {
        businessName: "Barbearia Central",
        headline: "Corte e barba",
        logoUrl: "https://res.cloudinary.com/demo/logo.png",
      },
    });

    expect(spec).toBeDefined();
    const [payload] = mockLoggerWarn.mock.calls[0] as [Record<string, unknown>, string];
    expect(payload).toMatchObject({ host: "res.cloudinary.com", reason: "http-error" });
  });
});
