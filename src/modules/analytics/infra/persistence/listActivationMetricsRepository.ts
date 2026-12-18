import { prisma } from "@/libs/prismaClient";

export const listActivationMetricsRepository = {
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({ where: { id: barbershopId }, select: { id: true } });
  },
  listActivationMetricForMetrics(barbershopId: string) {
    return prisma.activationMetric.findMany({
      where: { barbershopId },
      orderBy: { createdAt: "desc" },
    });
  },
};
