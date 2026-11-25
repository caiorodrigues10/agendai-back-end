/// <reference types="vitest/globals" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { designV3Enabled } from "./postTemplates";

const SHOP_A = "11111111-1111-4111-8111-111111111111";
const SHOP_B = "22222222-2222-4222-8222-222222222222";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("designV3Enabled — rollout global e por salão", () => {
  it("mantém a feature desligada quando a flag global não é 1", () => {
    vi.stubEnv("POST_DESIGN_V3", "0");
    vi.stubEnv("POST_DESIGN_V3_BARBERSHOP_IDS", "");
    expect(designV3Enabled(SHOP_A)).toBe(false);

    vi.stubEnv("POST_DESIGN_V3", "true");
    expect(designV3Enabled(SHOP_A)).toBe(false);
  });

  it("libera todos os salões quando a flag global está on sem allowlist", () => {
    vi.stubEnv("POST_DESIGN_V3", "1");
    vi.stubEnv("POST_DESIGN_V3_BARBERSHOP_IDS", "");
    expect(designV3Enabled(SHOP_A)).toBe(true);
    expect(designV3Enabled(SHOP_B)).toBe(true);
  });

  it("libera somente os salões da allowlist quando ela está configurada", () => {
    vi.stubEnv("POST_DESIGN_V3", "1");
    vi.stubEnv("POST_DESIGN_V3_BARBERSHOP_IDS", ` ${SHOP_A} , ${SHOP_B} `);
    expect(designV3Enabled(SHOP_A)).toBe(true);
    expect(designV3Enabled(SHOP_B)).toBe(true);
    expect(designV3Enabled("33333333-3333-4333-8333-333333333333")).toBe(false);
    expect(designV3Enabled(undefined)).toBe(false);
  });
});
