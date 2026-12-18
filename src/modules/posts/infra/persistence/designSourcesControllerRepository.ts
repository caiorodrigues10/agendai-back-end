import { prisma } from "@/libs/prismaClient";

export const designSourcesControllerRepository = {
  findBarbershopForList(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { businessSegment: true },
    });
  },
  listServiceForList(barbershopId: string) {
    return prisma.service.findMany({
      where: { barbershopId, active: true },
      select: {
        id: true,
        name: true,
        price: true,
        avgTimeMinutes: true,
        icon: true,
      },
      orderBy: { name: "asc" },
      take: 50,
    });
  },
  listServiceComboForList(barbershopId: string) {
    return prisma.serviceCombo.findMany({
      where: { barbershopId, deletedAt: null, isActive: true },
      select: {
        id: true,
        name: true,
        description: true,
        comboPrice: true,
        discountPercent: true,
        validUntil: true,
        items: {
          select: {
            service: { select: { id: true, name: true, price: true } },
          },
          orderBy: { sortOrder: "asc" },
        },
      },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      take: 30,
    });
  },
  listVoucherForList(barbershopId: string) {
    return prisma.voucher.findMany({
      where: {
        barbershopId,
        deletedAt: null,
        isActive: true,
        OR: [{ state: "ACTIVE" }, { state: null }],
      },
      select: {
        id: true,
        name: true,
        description: true,
        code: true,
        type: true,
        value: true,
        endAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
  },
};
