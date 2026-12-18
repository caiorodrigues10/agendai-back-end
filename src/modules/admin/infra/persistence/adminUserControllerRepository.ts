import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const adminUserControllerRepository = {
  findUserForAssertNotRemovingLastMaster(targetId: string) {
    return prisma.user.findUnique({
      where: { id: targetId },
      select: { role: true, active: true },
    });
  },
  countUserForAssertNotRemovingLastMaster(targetId: string) {
    return prisma.user.count({
      where: { role: "MASTER_ADMIN", active: true, id: { not: targetId } },
    });
  },
  listUserForList({
    where,
    skip,
    take,
  }: {
    where: Prisma.UserWhereInput;
    skip: number;
    take: number;
  }) {
    return prisma.user.findMany({
      where,
      skip,
      take,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        active: true,
        barbershopId: true,
        cpf: true,
        createdAt: true,
        barbershop: { select: { name: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  },
  countUserForList(where: Prisma.UserWhereInput) {
    return prisma.user.count({ where });
  },
  findUserExists(email: string) {
    return prisma.user.findUnique({ where: { email } });
  },
  findCpfInUse(normalizedCpf: string) {
    return prisma.user.findFirst({ where: { cpf: normalizedCpf } });
  },
  createUserForCreate({
    name,
    email,
    passwordHash,
    role,
    sanitizedBarbershopId,
    active,
    normalizedCpf,
  }: {
    name: string;
    email: string;
    passwordHash: string;
    role: "MASTER_ADMIN" | "OWNER" | "EMPLOYEE";
    sanitizedBarbershopId: string | null;
    active: boolean;
    normalizedCpf: string | null;
  }) {
    return prisma.user.create({
      data: {
        name,
        email,
        password: passwordHash,
        role,
        barbershopId: sanitizedBarbershopId,
        active,
        cpf: normalizedCpf,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        active: true,
        barbershopId: true,
        cpf: true,
      },
    });
  },
  createAuditLogForCreate(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
  findUserForUpdate(normalizedCpf: string, id: string) {
    return prisma.user.findFirst({ where: { cpf: normalizedCpf, id: { not: id } } });
  },
  updateUserForUpdate({
    where,
    data,
  }: {
    where: NonNullable<Prisma.UserUpdateArgs["where"]>;
    data: NonNullable<Prisma.UserUpdateArgs["data"]>;
  }) {
    return prisma.user.update({
      where,
      data,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        active: true,
        cpf: true,
        barbershopId: true,
      },
    });
  },
  createAuditLogForUpdate(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
  deleteUserForDelete(id: string) {
    return prisma.user.delete({ where: { id } });
  },
  createAuditLogForDelete(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
};
