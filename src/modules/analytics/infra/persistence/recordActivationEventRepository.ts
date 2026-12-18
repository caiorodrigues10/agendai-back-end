import { prisma } from "@/libs/prismaClient";

export const recordActivationEventRepository = {
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({ where: { id: barbershopId }, select: { id: true } });
  },
  createActivationMetricForMetric({
    barbershopId,
    event,
    metadata,
  }: {
    barbershopId: string;
    event: string;
    metadata: Record<string, unknown> | undefined;
  }) {
    return prisma.activationMetric.create({
      data: {
        barbershopId,
        event,
        metadata: metadata ?? undefined,
      },
    });
  },
};
