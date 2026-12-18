import type { FastifyReply, FastifyRequest } from "fastify";
import { beforeEach, expect, it, vi } from "vitest";
import { INTERNAL_PERMISSIONS } from "@/modules/admin/internalPermissions";
import { verifyFiscalAdmin } from "./verifyFiscalAdmin";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("@/libs/prismaClient", () => ({ prisma: { user: { findUnique } } }));

const reply = {} as FastifyReply;
function guard(method: string, role = "MASTER_ADMIN") {
  return verifyFiscalAdmin({
    method, user: { id: "test", role, permissions: [INTERNAL_PERMISSIONS.ALL] },
  } as unknown as FastifyRequest, reply);
}
beforeEach(() => {
  findUnique.mockReset().mockResolvedValue({
    id: "test", role: "MASTER_ADMIN", active: true, permissions: [INTERNAL_PERMISSIONS.FINANCE_READ],
  });
});

it("revalida permissões atuais em vez de confiar no perfil antigo", async () => {
  await expect(guard("GET")).resolves.toBeUndefined();
  await expect(guard("POST")).rejects.toMatchObject({ statusCode: 403 });
  await expect(guard("PUT")).rejects.toMatchObject({ statusCode: 403 });
});
it("bloqueia conta interna desativada inclusive em leitura", async () => {
  findUnique.mockResolvedValueOnce({ active: false });
  await expect(guard("GET")).rejects.toMatchObject({ statusCode: 403 });
});
it("mantém o fluxo do dono sem consulta administrativa", async () => {
  await guard("POST", "OWNER");
  expect(findUnique).not.toHaveBeenCalled();
});
