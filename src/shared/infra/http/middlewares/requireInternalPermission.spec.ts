import type { FastifyReply, FastifyRequest } from "fastify";
import { describe, expect, it } from "vitest";
import { INTERNAL_PERMISSIONS } from "@/modules/admin/internalPermissions";
import { requireInternalPermission } from "./requireInternalPermission";

describe("requireInternalPermission", () => {
  const reply = {} as FastifyReply;
  function requestWithPermissions(permissions?: string[]): FastifyRequest {
    const user: FastifyRequest["user"] = { id: "user-1", role: "MASTER_ADMIN", permissions };
    return { user } as FastifyRequest;
  }

  it("allows legacy master admins without explicit permissions", async () => {
    const middleware = requireInternalPermission(INTERNAL_PERMISSIONS.FINANCE_READ);
    const request = requestWithPermissions();

    await expect(middleware(request, reply)).resolves.toBeUndefined();
  });

  it("allows users with internal:all", async () => {
    const middleware = requireInternalPermission(INTERNAL_PERMISSIONS.FINANCE_READ);
    const request = requestWithPermissions([INTERNAL_PERMISSIONS.ALL]);

    await expect(middleware(request, reply)).resolves.toBeUndefined();
  });

  it("blocks users without the required scoped permission", async () => {
    const middleware = requireInternalPermission(INTERNAL_PERMISSIONS.TEAM_MANAGE);
    const request = requestWithPermissions([INTERNAL_PERMISSIONS.FINANCE_READ]);

    await expect(middleware(request, reply)).rejects.toMatchObject({ statusCode: 403 });
  });
});
