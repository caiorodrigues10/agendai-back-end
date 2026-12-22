import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const publicSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  active: true,
  barbershopId: true,
  createdAt: true,
  avatarUrl: true,
  permissions: true,
  phone: true,
} as const;

export const staffUserControllerRepository = {
  findUser(
    id: string,
    publicSelect: {
      readonly id: true;
      readonly name: true;
      readonly email: true;
      readonly role: true;
      readonly active: true;
      readonly barbershopId: true;
      readonly createdAt: true;
      readonly avatarUrl: true;
      readonly permissions: true;
      readonly phone: true;
    }
  ) {
    return prisma.user.findUnique({ where: { id }, select: publicSelect });
  },
  findUserForUpdate(email: string, id: string) {
    return prisma.user.findFirst({ where: { email, id: { not: id } } });
  },
  updateUserForUpdate({
    where,
    data,
  }: {
    where: NonNullable<Prisma.UserUpdateArgs["where"]>;
    data: NonNullable<Prisma.UserUpdateArgs["data"]>;
  }) {
    return prisma.user.update({ where, data, select: publicSelect });
  },
  findUserByCpf(cpf: string, excludeId: string) {
    return prisma.user.findFirst({ where: { cpf, id: { not: excludeId } }, select: { id: true } });
  },
  countActiveInShop(barbershopId: string, ids: string[]) {
    return prisma.user.count({ where: { id: { in: ids }, barbershopId, deletedAt: null } });
  },
  /** Grava a posição de cada id (0..n-1) numa única transação. */
  reorder(ids: string[]) {
    return prisma.$transaction(
      ids.map((id, index) => prisma.user.update({ where: { id }, data: { staffOrder: index } })),
    );
  },
  updateUserForDelete(id: string) {
    return prisma.user.update({
      where: { id },
      data: { active: false, deletedAt: new Date() },
    });
  },
};
