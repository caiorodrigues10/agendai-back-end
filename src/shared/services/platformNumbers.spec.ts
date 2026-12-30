import { beforeAll, describe, expect, it } from "vitest";
import { isExtraPlatformInstance } from "./platformNumbers";

describe("números extras do assistente", () => {
  beforeAll(() => {
    process.env.EVOLUTION_INSTANCE_NAME = "agenda";
  });

  it("aceita só os extras do número principal", () => {
    expect(isExtraPlatformInstance("agenda-bot2")).toBe(true);
    expect(isExtraPlatformInstance("agenda-bot")).toBe(false);
    expect(isExtraPlatformInstance("agenda-barbearia")).toBe(false);
    expect(isExtraPlatformInstance("shop-bot2")).toBe(false);
  });
});
