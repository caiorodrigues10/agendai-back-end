import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

const feedSelect = {
  id: true,
  barbershopId: true,
  type: true,
  title: true,
  content: true,
  imageUrl: true,
  videoUrl: true,
  format: true,
  _count: { select: { comments: true } },
  likes: true,
  createdAt: true,
  status: true,
  scheduledFor: true,
  publishedAt: true,
  primaryMediaId: true,
  secondaryMediaId: true,
  postMode: true,
  ctaText: true,
  designContent: true,
  author: { select: { name: true } },
} as const;

export const feedControllerRepository = {
  listFeedPostForList(where: NonNullable<Prisma.FeedPostFindManyArgs["where"]>) {
    return prisma.feedPost.findMany({ where, select: feedSelect, orderBy: { createdAt: "desc" } });
  },
  createFeedPostForCreate(data: NonNullable<Prisma.FeedPostCreateArgs["data"]>) {
    return prisma.feedPost.create({ data, select: feedSelect });
  },
  findFeedPostForUpdate(id: string) {
    return prisma.feedPost.findUnique({
      where: { id },
      select: {
        id: true,
        barbershopId: true,
        likes: true,
        status: true,
        imageUrl: true,
        imageAssetName: true,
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
    return prisma.feedPost.update({ where, data, select: feedSelect });
  },
  findFeedPostForDelete(id: string) {
    return prisma.feedPost.findUnique({
      where: { id },
      select: { id: true, barbershopId: true, imageAssetName: true },
    });
  },
  deleteFeedPostForDelete(id: string) {
    return prisma.feedPost.delete({ where: { id } });
  },
};
