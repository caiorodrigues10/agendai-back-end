import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveOwnerBotPhone } from "./botPhone";

function env(instance: string) {
  vi.stubEnv("OWNER_BOT_PHONE", "5511900000000");
  vi.stubEnv("EVOLUTION_API_URL", "http://evo.test");
  vi.stubEnv("EVOLUTION_API_KEY", "key");
  vi.stubEnv("EVOLUTION_INSTANCE_NAME", instance);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("resolveOwnerBotPhone", () => {
  it("usa o número conectado na Evolution", async () => {
    env("a");
    vi.stubGlobal("fetch", vi.fn(async () =>
      Response.json([{ name: "a", ownerJid: "5511911112222:3@s.whatsapp.net" }])
    ));
    expect(await resolveOwnerBotPhone()).toBe("5511911112222");
  });

  it("cai na env se a Evolution falhar", async () => {
    env("b");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect(await resolveOwnerBotPhone()).toBe("5511900000000");
  });
});
