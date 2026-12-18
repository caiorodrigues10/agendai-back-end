import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const mediaSelect = {
  id: true,
  url: true,
  mimeType: true,
  size: true,
  createdAt: true,
  inGallery: true,
  title: true,
  priceCents: true,
} as const;

export const postMediaControllerRepository = {
  countPostMediaForAssertGalleryCapacity(barbershopId: string) {
    return prisma.postMedia.count({ where: { barbershopId, inGallery: true } });
  },
  listPostMediaForList(where: NonNullable<Prisma.PostMediaFindManyArgs["where"]>) {
    return prisma.postMedia.findMany({
      where,
      orderBy: { createdAt: "desc" },
      select: mediaSelect,
    });
  },
  createPostMediaForUpload(data: NonNullable<Prisma.PostMediaCreateArgs["data"]>) {
    return prisma.postMedia.create({ data, select: mediaSelect });
  },
  findPostMediaForUpdate(id: string) {
    return prisma.postMedia.findUnique({ where: { id } });
  },
  updatePostMediaForUpdate({
    id,
    data,
    mediaSelect,
  }: {
    id: string;
    data: {
      inGallery?: boolean | undefined;
      title?: string | null | undefined;
      priceCents?: number | null | undefined;
    };
    mediaSelect: {
      readonly id: true;
      readonly url: true;
      readonly mimeType: true;
      readonly size: true;
      readonly createdAt: true;
      readonly inGallery: true;
      readonly title: true;
      readonly priceCents: true;
    };
  }) {
    return prisma.postMedia.update({ where: { id }, data, select: mediaSelect });
  },
  findPostMediaForRemove(id: string) {
    return prisma.postMedia.findUnique({ where: { id } });
  },
  countFeedPostForRemove(id: string) {
    return prisma.feedPost.count({
      where: {
        OR: [{ primaryMediaId: id }, { secondaryMediaId: id }],
        status: { notIn: ["PUBLISHED"] },
      },
    });
  },
  deletePostMediaForRemove(id: string) {
    return prisma.postMedia.delete({ where: { id } });
  },
};
