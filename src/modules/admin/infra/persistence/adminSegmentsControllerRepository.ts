import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const adminSegmentsControllerRepository = {
  groupBarbershopForList() {
    return prisma.barbershop.groupBy({
      by: ["businessSegment"],
      _count: { _all: true },
    });
  },
  countProductForConflicts(barbershopId: string) {
    return prisma.product.count({
      where: { barbershopId, active: true },
    });
  },
  countEquipmentForConflicts(barbershopId: string) {
    return prisma.equipment.count({
      where: { barbershopId, isActive: true },
    });
  },
  countCommissionEntryForConflicts(barbershopId: string) {
    return prisma.commissionEntry.count({ where: { barbershopId } });
  },
  countCashMovementForConflicts(barbershopId: string) {
    return prisma.cashMovement.count({
      where: { barbershopId, type: "TIP" },
    });
  },
  countSalonClientForConflicts(barbershopId: string) {
    return prisma.salonClient.count({ where: { barbershopId } });
  },
  findBarbershopForUpdateSegment(id: string) {
    return prisma.barbershop.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        businessSegment: true,
        businessSegmentOther: true,
        targetAudience: true,
      },
    });
  },
  updateBarbershopForUpdateSegment({
    where,
    data,
  }: {
    where: NonNullable<Prisma.BarbershopUpdateArgs["where"]>;
    data: NonNullable<Prisma.BarbershopUpdateArgs["data"]>;
  }) {
    return prisma.barbershop.update({ where, data });
  },
  createAuditLogForUpdateSegment(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
};
