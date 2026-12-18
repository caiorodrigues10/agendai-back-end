import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

const postSelect = {
  id: true,
  barbershopId: true,
  type: true,
  title: true,
  content: true,
  imageUrl: true,
  videoUrl: true,
  likes: true,
  createdAt: true,
  status: true,
  scheduledFor: true,
  publishedAt: true,
  postMode: true,
  ctaText: true,
  templateKey: true,
  format: true,
  paletteKey: true,
  designOptions: true,
  designKey: true,
  designVersion: true,
  designOverrides: true,
  designContent: true,
  primaryMediaId: true,
  secondaryMediaId: true,
  author: { select: { name: true } },
  barbershop: {
    select: {
      businessSegment: true,
      name: true,
      whatsapp: true,
    },
  },
} as const;

export const postsControllerRepository = {
  findBarbershopForAssertShopWhatsAppConnected(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { evolutionInstanceName: true },
    });
  },
  findBarbershopForLoadPostContext(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { id: true, name: true, logoUrl: true, whatsapp: true, businessSegment: true },
    });
  },
  findPostMediaForLoadMediaDataUrl(mediaId: string, barbershopId: string) {
    return prisma.postMedia.findFirst({
      where: { id: mediaId, barbershopId },
      select: { url: true },
    });
  },
  findBarbershopForResolveDefaultDesignSelection(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { businessSegment: true },
    });
  },
  findBarbershopForAssertDesignAllowedForShop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { businessSegment: true },
    });
  },
  findBarbershopForDesigns(queryBarbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: queryBarbershopId },
      select: { businessSegment: true },
    });
  },
  findBarbershopForDesignPreview(bodyBarbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: bodyBarbershopId },
      select: { businessSegment: true, name: true, logoUrl: true, whatsapp: true },
    });
  },
  createFeedPostForCreate(data: NonNullable<Prisma.FeedPostCreateArgs["data"]>) {
    return prisma.feedPost.create({ data, select: postSelect });
  },
  findFeedPostForUpdate(id: string) {
    return prisma.feedPost.findUnique({
      where: { id },
      select: {
        id: true,
        barbershopId: true,
        status: true,
        title: true,
        ctaText: true,
        postMode: true,
        templateKey: true,
        format: true,
        paletteKey: true,
        designOptions: true,
        designKey: true,
        designVersion: true,
        designOverrides: true,
        designContent: true,
        primaryMediaId: true,
        secondaryMediaId: true,
        imageAssetName: true,
        barbershop: {
          select: {
            businessSegment: true,
            name: true,
            whatsapp: true,
          },
        },
      },
    });
  },
  updateFeedPostForUpdate({
    where,
    data,
  }: {
    where: NonNullable<Prisma.FeedPostUpdateArgs["where"]>;
    data: NonNullable<Prisma.FeedPostUpdateArgs["data"]>;
  }) {
    return prisma.feedPost.update({ where, data, select: postSelect });
  },
  findExisting(id: string) {
    return prisma.feedPost.findUnique({
      where: { id },
      select: {
        id: true,
        barbershopId: true,
        status: true,
        templateKey: true,
        primaryMediaId: true,
        secondaryMediaId: true,
      },
    });
  },
  updateAllFeedPostForPublish(id: string) {
    return prisma.feedPost.updateMany({
      where: { id, status: { in: ["DRAFT", "SCHEDULED"] } },
      data: { status: "PUBLISHED", publishedAt: new Date(), scheduledFor: null },
    });
  },
  findPost(where: NonNullable<Prisma.FeedPostFindUniqueArgs["where"]>) {
    return prisma.feedPost.findUnique({ where, select: postSelect });
  },
  findFeedPostForSchedule(id: string) {
    return prisma.feedPost.findUnique({
      where: { id },
      select: {
        id: true,
        barbershopId: true,
        status: true,
        templateKey: true,
        primaryMediaId: true,
        secondaryMediaId: true,
      },
    });
  },
  updateFeedPostForSchedule({
    where,
    data,
  }: {
    where: NonNullable<Prisma.FeedPostUpdateArgs["where"]>;
    data: NonNullable<Prisma.FeedPostUpdateArgs["data"]>;
  }) {
    return prisma.feedPost.update({ where, data, select: postSelect });
  },
  findFeedPostForCancelSchedule(id: string) {
    return prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, status: true },
    });
  },
  updateFeedPostForCancelSchedule({
    where,
    data,
  }: {
    where: NonNullable<Prisma.FeedPostUpdateArgs["where"]>;
    data: NonNullable<Prisma.FeedPostUpdateArgs["data"]>;
  }) {
    return prisma.feedPost.update({ where, data, select: postSelect });
  },
  findFeedPostForSendWhatsapp(id: string) {
    return prisma.feedPost.findUnique({
      where: { id },
      select: {
        id: true,
        barbershopId: true,
        status: true,
        title: true,
        ctaText: true,
        imageUrl: true,
      },
    });
  },
  findFeedPostForWhatsappAudience(id: string) {
    return prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, status: true },
    });
  },
  findBarbershopForWhatsappAudience(existingBarbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: existingBarbershopId },
      select: { evolutionInstanceName: true },
    });
  },
  countSalonClientForWhatsappAudience(existingBarbershopId: string) {
    return prisma.salonClient.count({
      where: { barbershopId: existingBarbershopId, whatsapp: { not: "" } },
    });
  },
  listFeedPostForList({
    where,
    orderBy,
    skip,
    take,
  }: {
    where: NonNullable<Prisma.FeedPostFindManyArgs["where"]>;
    orderBy: NonNullable<Prisma.FeedPostFindManyArgs["orderBy"]>;
    skip: number;
    take: number;
  }) {
    return prisma.feedPost.findMany({ where, select: postSelect, orderBy, skip, take });
  },
  countFeedPostForList(where: {
    status?: "DRAFT" | "SCHEDULED" | "PUBLISHED" | undefined;
    barbershopId: string;
  }) {
    return prisma.feedPost.count({ where });
  },
  listFeedPostForListScheduled(where: NonNullable<Prisma.FeedPostFindManyArgs["where"]>) {
    return prisma.feedPost.findMany({
      where,
      select: postSelect,
      orderBy: { scheduledFor: "asc" },
    });
  },
  findBarbershopForGetConfig(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { autoPostEnabled: true },
    });
  },
  updateBarbershopForSaveConfig(bodyBarbershopId: string, bodyAutoPostEnabled: boolean) {
    return prisma.barbershop.update({
      where: { id: bodyBarbershopId },
      data: { autoPostEnabled: bodyAutoPostEnabled },
      select: { autoPostEnabled: true },
    });
  },
  findFeedPostForDelete(id: string) {
    return prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, status: true, imageAssetName: true },
    });
  },
  deleteFeedPostForDelete(id: string) {
    return prisma.feedPost.delete({ where: { id } });
  },
};
