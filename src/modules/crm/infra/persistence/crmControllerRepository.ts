import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const crmControllerRepository = {
  findCrmBackfillRunForBackfillAll() {
    return prisma.crmBackfillRun.findFirst({
      where: { scope: "GLOBAL", status: "RUNNING" },
      select: { id: true },
    });
  },
  listBarbershopForBackfillAll() {
    return prisma.barbershop.findMany({ where: { active: true }, select: { id: true } });
  },
  listCrmBackfillRunForBackfillRuns(shop: string) {
    return prisma.crmBackfillRun.findMany({
      where: { barbershopId: shop },
      orderBy: { startedAt: "desc" },
      take: 20,
    });
  },
  listSalonClientForPreviewCampaign(where: NonNullable<Prisma.SalonClientFindManyArgs["where"]>) {
    return prisma.salonClient.findMany({ where, select: { id: true, name: true } });
  },
  findBarbershopForCreateCampaign(shop: string) {
    return prisma.barbershop.findUnique({
      where: { id: shop },
      select: { evolutionInstanceName: true },
    });
  },
  listSalonClientForCreateCampaign(where: NonNullable<Prisma.SalonClientFindManyArgs["where"]>) {
    return prisma.salonClient.findMany({ where, select: { id: true, whatsapp: true } });
  },
  createCrmCampaignForCreateCampaign(data: NonNullable<Prisma.CrmCampaignCreateArgs["data"]>) {
    return prisma.crmCampaign.create({ data, include: { recipients: true } });
  },
  updateCrmCampaignRecipientForCreateCampaign({
    where,
    data,
  }: {
    where: NonNullable<Prisma.CrmCampaignRecipientUpdateArgs["where"]>;
    data: NonNullable<Prisma.CrmCampaignRecipientUpdateArgs["data"]>;
  }) {
    return prisma.crmCampaignRecipient.update({ where, data });
  },
  findCrmCampaignForCampaign(id: string, shop: string) {
    return prisma.crmCampaign.findFirst({
      where: { id, barbershopId: shop },
      include: {
        recipients: { include: { client: { select: { id: true, name: true, whatsapp: true } } } },
      },
    });
  },
  listCrmCampaignForListCampaigns({
    where,
    queryPage,
    queryLimit,
  }: {
    where: {
      createdAt?: { lte?: Date | undefined; gte?: Date | undefined } | undefined;
      status?: "CANCELED" | "DRAFT" | "SENT" | "FAILED" | "PARTIAL" | "QUEUED" | undefined;
      barbershopId: string;
    };
    queryPage: number;
    queryLimit: number;
  }) {
    return prisma.crmCampaign.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (queryPage - 1) * queryLimit,
      take: queryLimit,
    });
  },
  countCrmCampaignForListCampaigns(where: {
    createdAt?: { lte?: Date | undefined; gte?: Date | undefined } | undefined;
    status?: "CANCELED" | "DRAFT" | "SENT" | "FAILED" | "PARTIAL" | "QUEUED" | undefined;
    barbershopId: string;
  }) {
    return prisma.crmCampaign.count({ where });
  },
};
