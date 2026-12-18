import { adminReferralsControllerRepository } from "@/modules/admin/infra/persistence/adminReferralsControllerRepository";
import { FastifyRequest, FastifyReply } from "fastify";

export class AdminReferralsController {
  async getStats(_request: FastifyRequest, reply: FastifyReply) {
    const [totalReferrals, converted, rejected, pending] = await Promise.all([
      adminReferralsControllerRepository.countTotalReferrals(),
      adminReferralsControllerRepository.countConverted(),
      adminReferralsControllerRepository.countRejected(),
      adminReferralsControllerRepository.countPending(),
    ]);

    const conversionRate =
      totalReferrals > 0 ? Number(((converted / totalReferrals) * 100).toFixed(1)) : 0;

    const topReferrers = await adminReferralsControllerRepository.groupReferralForGetStats();

    // `referrerBarbershopId` é anulável no groupBy; os casts preservam o
    // runtime (null vira "sem correspondência" no `in`/`get`, como sempre).
    const barbershopIds = topReferrers.map(
      (r: { referrerBarbershopId: string | null }) => r.referrerBarbershopId
    );
    const barbershops =
      await adminReferralsControllerRepository.listBarbershopForGetStats(barbershopIds);
    const barbershopMap = new Map(
      barbershops.map((b: { id: string; name: string }) => [b.id, b.name])
    );

    const topReferrersFormatted = topReferrers.map(
      (r: {
        referrerBarbershopId: string | null;
        _count: { id: number };
        _sum: { rewardDays: number | null };
      }) => ({
        barbershopId: r.referrerBarbershopId,
        barbershopName: barbershopMap.get(r.referrerBarbershopId as string) ?? "Desconhecido",
        totalReferrals: r._count.id,
        creditDays: r._sum.rewardDays ?? 0,
      })
    );

    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);

    const monthlyReferrals =
      await adminReferralsControllerRepository.listReferralForGetStats(twelveMonthsAgo);

    const monthlyMap = new Map<string, number>();
    for (const r of monthlyReferrals) {
      const key = `${r.createdAt.getFullYear()}-${String(r.createdAt.getMonth() + 1).padStart(2, "0")}`;
      monthlyMap.set(key, (monthlyMap.get(key) ?? 0) + 1);
    }
    const monthlyEvolution = Array.from(monthlyMap.entries()).map(([month, count]) => ({
      month,
      count,
    }));

    const totalCreditDays =
      (await adminReferralsControllerRepository.aggregateReferralForGetStats())._sum.rewardDays ??
      0;

    return reply.send({
      success: true,
      data: {
        totalReferrals,
        converted,
        rejected,
        pending,
        conversionRate,
        totalCreditDays,
        topReferrers: topReferrersFormatted,
        monthlyEvolution,
      },
    });
  }
}
