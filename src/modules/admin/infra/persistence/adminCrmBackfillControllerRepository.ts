import { prisma } from "@/libs/prismaClient";

export const adminCrmBackfillControllerRepository = {
  listCrmBackfillRunForRuns({
    where,
    page,
    limit,
  }: {
    where: {
      barbershopId?: string | undefined;
      scope?: "TENANT" | "GLOBAL" | undefined;
      status?: "SUCCEEDED" | "FAILED" | "RUNNING" | undefined;
    };
    page: number;
    limit: number;
  }) {
    return prisma.crmBackfillRun.findMany({
      where,
      orderBy: { startedAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        barbershopId: true,
        version: true,
        status: true,
        scope: true,
        triggeredById: true,
        linkedRecords: true,
        createdEvents: true,
        totalEvents: true,
        error: true,
        startedAt: true,
        completedAt: true,
        barbershop: { select: { name: true } },
      },
    });
  },
  countTotal(where: {
    barbershopId?: string | undefined;
    scope?: "TENANT" | "GLOBAL" | undefined;
    status?: "SUCCEEDED" | "FAILED" | "RUNNING" | undefined;
  }) {
    return prisma.crmBackfillRun.count({ where });
  },
  countRunningGlobal() {
    return prisma.crmBackfillRun.count({ where: { status: "RUNNING", scope: "GLOBAL" } });
  },
  listUserForRuns(userIds: string[]) {
    return prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, name: true, email: true },
    });
  },
};
