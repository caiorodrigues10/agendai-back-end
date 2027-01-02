import type { FastifyReply, FastifyRequest } from "fastify";
import { getShopTimezone, shopMonthRange } from "@/modules/financial/ledger/shopTime";
import { assertShopAccess } from "@/modules/barbershops/utils/assertShopAccess";
import { SERVICE_AREA_LABELS, SERVICE_AREAS } from "@/modules/barbershops/utils/serviceAreas";
import { loadAreaByService, type AreaByService } from "@/modules/whatsappOwnerBot/areaSummary";
import { ProfitRepository } from "./profitRepository";

export type AreaRevenue = { label: string; revenue: number; count: number };

type Done = {
  serviceId: string | null;
  finalPrice: unknown;
  service: { price: unknown } | null;
  clientPackageId?: string | null;
};

/** Mesma regra do motor de lucro: sessão de pacote não gera receita. */
export function sumByArea(done: Done[], areas: AreaByService): AreaRevenue[] {
  if (new Set(areas.values()).size < 2) return [];
  return [...SERVICE_AREAS, null]
    .map((area) => {
      const items = done.filter(
        (item) => !item.clientPackageId && (areas.get(item.serviceId ?? "") ?? null) === area
      );
      const cents = items.reduce(
        (sum, item) => sum + Math.round(Number(item.finalPrice ?? item.service?.price ?? 0) * 100),
        0
      );
      return {
        label: area ? SERVICE_AREA_LABELS[area] : "Sem modalidade",
        revenue: cents / 100,
        count: items.length,
      };
    })
    .filter((row) => row.count > 0);
}

export async function revenueByArea(barbershopId: string, range: { start: Date; end: Date }) {
  const areas = await loadAreaByService(barbershopId);
  if (new Set(areas.values()).size < 2) return [];
  const repo = new ProfitRepository();
  const [appointments, queueItems] = await Promise.all([
    repo.getCompletedAppointments(barbershopId, range),
    repo.getQueueCompletions(barbershopId, range),
  ]);
  return sumByArea([...appointments, ...queueItems], areas);
}

export async function getRevenueByArea(request: FastifyRequest, reply: FastifyReply) {
  const { barbershopId, period } = request.params as { barbershopId: string; period: string };
  assertShopAccess(request.user, barbershopId);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return reply.status(400).send({ success: false, message: "Período inválido" });
  }
  const timezone = await getShopTimezone(barbershopId);
  const data = await revenueByArea(barbershopId, shopMonthRange(period, timezone));
  return reply.send({ success: true, data });
}
