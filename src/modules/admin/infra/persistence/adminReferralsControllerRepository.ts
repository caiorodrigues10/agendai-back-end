import { prisma } from "@/libs/prismaClient";

export const adminReferralsControllerRepository = {
  countTotalReferrals() {
    return prisma.referral.count();
  },
  countConverted() {
    return prisma.referral.count({ where: { status: "REWARDED" } });
  },
  countRejected() {
    return prisma.referral.count({ where: { status: "REJECTED" } });
  },
  countPending() {
    return prisma.referral.count({ where: { status: "PENDING" } });
  },
  groupReferralForGetStats() {
    return prisma.referral.groupBy({
      by: ["referrerBarbershopId"],
      where: { status: "REWARDED" },
      _count: { id: true },
      _sum: { rewardDays: true },
      orderBy: { _count: { id: "desc" } },
      take: 10,
    });
  },
  listBarbershopForGetStats(barbershopIds: (string | null)[]) {
    return prisma.barbershop.findMany({
      where: { id: { in: barbershopIds as string[] } },
      select: { id: true, name: true },
    });
  },
  listReferralForGetStats(twelveMonthsAgo: Date) {
    return prisma.referral.findMany({
      where: { createdAt: { gte: twelveMonthsAgo } },
      select: { createdAt: true },
      orderBy: { createdAt: "asc" },
    });
  },
  aggregateReferralForGetStats() {
    return prisma.referral.aggregate({
      where: { status: "REWARDED" },
      _sum: { rewardDays: true },
    });
  },
};
