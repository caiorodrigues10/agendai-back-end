import { prisma } from "@/libs/prismaClient";

export const adminProductControllerRepository = {
  countBarbershopForAdoption() {
    return prisma.barbershop.count();
  },
  groupCatalogShops() {
    return prisma.product.groupBy({ by: ["barbershopId"], where: { active: true } });
  },
  countProductsTotal() {
    return prisma.product.count();
  },
  countProductsActive() {
    return prisma.product.count({ where: { active: true } });
  },
  countProductCategoryForAdoption() {
    return prisma.productCategory.count();
  },
  countOutOfStock() {
    return prisma.product.count({
      where: { active: true, trackStock: true, stockQty: { lte: 0 } },
    });
  },
  groupCategory() {
    return prisma.product.groupBy({
      by: ["categoryId"],
      where: { active: true },
      _count: { _all: true },
      orderBy: { _count: { categoryId: "desc" } },
      take: 6,
    });
  },
  listProductCategoryForAdoption(categoryIds: string[]) {
    return prisma.productCategory.findMany({
      where: { id: { in: categoryIds } },
      select: { id: true, name: true },
    });
  },
};
