import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const adminBarbershopControllerRepository = {
  listBarbershopForList({
    where,
    skip,
    take,
  }: {
    where: Prisma.BarbershopWhereInput;
    skip: number;
    take: number;
  }) {
    return prisma.barbershop.findMany({
      where,
      skip,
      take,
      select: {
        id: true,
        name: true,
        cnpj: true,
        whatsapp: true,
        address: true,
        active: true,
        approvalStatus: true,
        createdAt: true,
        _count: { select: { users: true, appointments: true, queue: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  },
  countBarbershopForList(where: Prisma.BarbershopWhereInput) {
    return prisma.barbershop.count({ where });
  },
  updateBarbershopForUpdateStatus({
    where,
    data,
  }: {
    where: NonNullable<Prisma.BarbershopUpdateArgs["where"]>;
    data: NonNullable<Prisma.BarbershopUpdateArgs["data"]>;
  }) {
    return prisma.barbershop.update({ where, data });
  },
  createAuditLogForUpdateStatus(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
  findOwnerInviteForResendInvite(id: string) {
    return prisma.ownerInvite.findFirst({
      where: { barbershopId: id },
      orderBy: { createdAt: "desc" },
    });
  },
  updateOwnerInviteForResendInvite(latestId: string) {
    return prisma.ownerInvite.update({
      where: { id: latestId },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
  },
  createOwnerInviteForResendInvite(data: NonNullable<Prisma.OwnerInviteCreateArgs["data"]>) {
    return prisma.ownerInvite.create({ data, select: { id: true, email: true, expiresAt: true } });
  },
  findBarbershopForResendInvite(id: string) {
    return prisma.barbershop.findUnique({ where: { id }, select: { name: true } });
  },
  findUserForResendInvite(latestEmail: string, id: string) {
    return prisma.user.findFirst({
      where: { email: latestEmail, barbershopId: id, deletedAt: null },
      select: { name: true },
    });
  },
  createAuditLogForResendInvite(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
};
