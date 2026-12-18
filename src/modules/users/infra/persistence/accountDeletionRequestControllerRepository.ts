import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const accountDeletionRequestControllerRepository = {
  findAccountDeletionRequestForCreate(
    where: NonNullable<Prisma.AccountDeletionRequestFindFirstArgs["where"]>
  ) {
    return prisma.accountDeletionRequest.findFirst({ where, orderBy: { requestedAt: "desc" } });
  },
  createAccountDeletionRequestForCreate(
    data: NonNullable<Prisma.AccountDeletionRequestCreateArgs["data"]>
  ) {
    return prisma.accountDeletionRequest.create({ data });
  },
};
