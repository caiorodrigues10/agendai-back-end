/// <reference types="vitest/globals" />
import { assertDbRole } from "./assertDbRole";

const client = (rolsuper: boolean, rolbypassrls: boolean) => ({
  $queryRaw: async () => [{ role: "r", rolsuper, rolbypassrls }],
});

describe("assertDbRole", () => {
  it("recusa superuser quando a RLS é obrigatória", async () => {
    await expect(
      assertDbRole(client(true, false), { warn: vi.fn() }, { DB_REQUIRE_RLS: "true" })
    ).rejects.toThrow("ignora RLS");
  });

  it("só avisa em produção sem a flag", async () => {
    const warn = vi.fn();
    await assertDbRole(client(false, true), { warn }, { NODE_ENV: "production" });
    expect(warn).toHaveBeenCalledOnce();
  });

  it("aceita papel restrito", async () => {
    const warn = vi.fn();
    await assertDbRole(client(false, false), { warn }, { DB_REQUIRE_RLS: "true" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("não derruba o boot se o banco estiver fora e a flag desligada", async () => {
    const offline = { $queryRaw: async () => Promise.reject(new Error("offline")) };
    await expect(
      assertDbRole(offline, { warn: vi.fn() }, { NODE_ENV: "production" })
    ).resolves.toBeUndefined();
  });
});
