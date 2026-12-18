import type { FastifyReply, FastifyRequest } from "fastify";
import { INTERNAL_PERMISSIONS } from "@/modules/admin/internalPermissions";
import { verifyInternalAdmin } from "./verifyInternalAdmin";
import { requireInternalPermission } from "./requireInternalPermission";

/** Executar após authenticate e authorize de dono ou administrador interno. */
export async function verifyFiscalAdmin(request: FastifyRequest, reply: FastifyReply) {
  if (request.user?.role !== "MASTER_ADMIN") return;
  await verifyInternalAdmin(request, reply);
  const read = request.method === "GET" || request.method === "HEAD";
  await requireInternalPermission(
    read ? INTERNAL_PERMISSIONS.FINANCE_READ : INTERNAL_PERMISSIONS.ALL
  )(request, reply);
}
