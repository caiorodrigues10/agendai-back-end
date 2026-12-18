import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const productUseCasesRepository = {
  listProductReservationForReservationsForPage({
    barbershopId,
    productIds,
    now,
    includeCustomer,
  }: {
    barbershopId: string;
    productIds: string[];
    now: Date;
    includeCustomer: boolean;
  }) {
    return prisma.productReservation.findMany({
      where: {
        barbershopId,
        productId: { in: productIds },
        status: "RESERVED",
        expiresAt: { gt: now },
      },
      select: {
        id: true,
        productId: true,
        quantity: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        ...(includeCustomer ? { customerName: true, whatsapp: true } : {}),
      },
      orderBy: { createdAt: "asc" },
    });
  },
  findBarbershopForListProducts(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { timezone: true },
    });
  },
  listProduct(ids: string[]) {
    return prisma.product.findMany({
      where: { id: { in: ids } },
      include: { category: true },
    });
  },
  listCatalogPage({
    where,
    queryPage,
    queryLimit,
  }: {
    where: Prisma.ProductWhereInput;
    queryPage: number;
    queryLimit: number;
  }) {
    return prisma.product.findMany({
      where,
      include: { category: true },
      orderBy: { name: "asc" },
      skip: (queryPage - 1) * queryLimit,
      take: queryLimit,
    });
  },
  countProduct(where: Prisma.ProductWhereInput) {
    return prisma.product.count({ where });
  },
  findBarbershopForListPublicSaleProducts(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { id: true },
    });
  },
  listProductSuggestions({
    where,
    orderBy,
  }: {
    where: NonNullable<Prisma.ProductFindManyArgs["where"]>;
    orderBy: NonNullable<Prisma.ProductFindManyArgs["orderBy"]>;
  }) {
    return prisma.product.findMany({
      where,
      select: {
        id: true,
        name: true,
        description: true,
        imageUrl: true,
        salePrice: true,
        stockQty: true,
        minStock: true,
        trackStock: true,
        unitLabel: true,
        category: { select: { id: true, name: true, color: true } },
      },
      orderBy,
      take: 20,
    });
  },
  listLowStockProducts({
    where,
    orderBy,
    take,
  }: {
    where: NonNullable<Prisma.ProductFindManyArgs["where"]>;
    orderBy: NonNullable<Prisma.ProductFindManyArgs["orderBy"]>;
    take: number;
  }) {
    return prisma.product.findMany({
      where,
      select: { id: true, name: true, stockQty: true, minStock: true },
      orderBy,
      take,
    });
  },
  findProductCategoryForCreateProduct(dataCategoryId: string, barbershopId: string) {
    return prisma.productCategory.findFirst({ where: { id: dataCategoryId, barbershopId } });
  },
  findProduct(id: string, barbershopId: string) {
    return prisma.product.findFirst({ where: { id, barbershopId } });
  },
  findProductCategoryForUpdateProduct(
    data: Prisma.ProductUncheckedUpdateInput,
    barbershopId: string
  ) {
    return prisma.productCategory.findFirst({
      where: { id: String(data.categoryId), barbershopId },
    });
  },
  updateProduct(id: string, updateData: Prisma.ProductUncheckedUpdateInput) {
    return prisma.product.update({
      where: { id },
      data: updateData,
    });
  },
  countStockMovementForDeleteProduct(id: string, barbershopId: string) {
    return prisma.stockMovement.count({ where: { productId: id, barbershopId } });
  },
  countInventoryReceiptItemForDeleteProduct(id: string) {
    return prisma.inventoryReceiptItem.count({ where: { productId: id } });
  },
  countRetailSaleLineForDeleteProduct(id: string) {
    return prisma.retailSaleLine.count({ where: { productId: id } });
  },
  countRetailSaleRefundLineForDeleteProduct(id: string) {
    return prisma.retailSaleRefundLine.count({ where: { productId: id } });
  },
  countProductReservationForDeleteProduct(id: string, barbershopId: string) {
    return prisma.productReservation.count({
      where: { productId: id, barbershopId, status: "RESERVED", expiresAt: { gt: new Date() } },
    });
  },
  deleteAllProduct(id: string, barbershopId: string) {
    return prisma.product.deleteMany({ where: { id, barbershopId } });
  },
  findProductForUploadImage(id: string, barbershopId: string) {
    return prisma.product.findFirst({ where: { id, barbershopId } });
  },
  updateProductForUploadImage(id: string, resultPublicUrl: string) {
    return prisma.product.update({ where: { id }, data: { imageUrl: resultPublicUrl } });
  },
  listShopCategories(barbershopId: string) {
    return prisma.productCategory.findMany({ where: { barbershopId }, orderBy: { name: "asc" } });
  },
  createManyProductCategoryForListCategories(
    defaults: { name: string; color: string; icon: string }[],
    barbershopId: string
  ) {
    return prisma.productCategory.createMany({
      data: defaults.map((d) => ({ barbershopId, ...d })),
    });
  },
  createProductCategoryForCreateCategory({
    barbershopId,
    formattedName,
    dataColor,
    dataIcon,
  }: {
    barbershopId: string;
    formattedName: string;
    dataColor: string | undefined;
    dataIcon: string | undefined;
  }) {
    return prisma.productCategory.create({
      data: { barbershopId, name: formattedName, color: dataColor, icon: dataIcon },
    });
  },
  findProductCategoryForUpdateCategory(id: string, barbershopId: string) {
    return prisma.productCategory.findFirst({ where: { id, barbershopId } });
  },
  updateProductCategoryForUpdateCategory(
    id: string,
    data: Prisma.ProductCategoryUncheckedUpdateInput
  ) {
    return prisma.productCategory.update({ where: { id }, data });
  },
  findProductCategoryForDeleteCategory(id: string, barbershopId: string) {
    return prisma.productCategory.findFirst({ where: { id, barbershopId } });
  },
  countProductForDeleteCategory(id: string, barbershopId: string) {
    return prisma.product.count({ where: { categoryId: id, barbershopId } });
  },
  updateAllProductForDeleteCategory(id: string, barbershopId: string) {
    return prisma.product.updateMany({
      where: { categoryId: id, barbershopId },
      data: { categoryId: null },
    });
  },
  deleteProductCategoryForDeleteCategory(id: string) {
    return prisma.productCategory.delete({ where: { id } });
  },
  listSupplier(barbershopId: string) {
    return prisma.supplier.findMany({ where: { barbershopId }, orderBy: { name: "asc" } });
  },
  createSupplier(data: Prisma.SupplierUncheckedCreateInput, barbershopId: string) {
    return prisma.supplier.create({ data: { ...data, barbershopId } });
  },
  findSupplier(id: string, barbershopId: string) {
    return prisma.supplier.findFirst({ where: { id, barbershopId } });
  },
  updateSupplier(id: string, data: Prisma.SupplierUncheckedUpdateInput) {
    return prisma.supplier.update({ where: { id }, data });
  },
  listStockMovementForListMovements({
    where,
    page,
    limit,
  }: {
    where: { barbershopId: string };
    page: number;
    limit: number;
  }) {
    return prisma.stockMovement.findMany({
      where,
      include: { product: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    });
  },
  countStockMovementForListMovements(where: { barbershopId: string }) {
    return prisma.stockMovement.count({ where });
  },
  listInventoryReceiptForListReceipts({
    where,
    page,
    limit,
  }: {
    where: { barbershopId: string };
    page: number;
    limit: number;
  }) {
    return prisma.inventoryReceipt.findMany({
      where,
      include: {
        supplier: { select: { id: true, name: true } },
        items: { include: { product: { select: { id: true, name: true } } } },
      },
      orderBy: { receivedAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    });
  },
  countInventoryReceiptForListReceipts(where: { barbershopId: string }) {
    return prisma.inventoryReceipt.count({ where });
  },
  findRetailSaleForGetSale(id: string, barbershopId: string) {
    return prisma.retailSale.findFirst({
      where: { id, barbershopId },
      include: { lines: true, refunds: { include: { lines: true } }, fiado: true },
    });
  },
  listRetailSaleForListSales({
    where,
    page,
    limit,
  }: {
    where: { barbershopId: string };
    page: number;
    limit: number;
  }) {
    return prisma.retailSale.findMany({
      where,
      include: { lines: true },
      orderBy: { soldAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    });
  },
  countRetailSaleForListSales(where: { barbershopId: string }) {
    return prisma.retailSale.count({ where });
  },
  listProductForReports(barbershopId: string) {
    return prisma.product.findMany({
      where: { barbershopId, trackStock: true, active: true },
      select: {
        id: true,
        name: true,
        stockQty: true,
        minStock: true,
        trackStock: true,
        type: true,
        averageCost: true,
      },
    });
  },
  groupRetailSaleForReports(where: NonNullable<Prisma.RetailSaleGroupByArgs["where"]>) {
    return prisma.retailSale.groupBy({
      by: ["soldById"],
      where,
      _sum: { total: true },
      _count: { id: true },
    });
  },
  listUserForReports(staffIds: string[]) {
    return prisma.user.findMany({
      where: { id: { in: staffIds } },
      select: { id: true, name: true },
    });
  },
  findBarbershopForPreviewTemplate(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { businessSegment: true },
    });
  },
  findCatalogTemplateInstallForPreviewTemplate(
    where: NonNullable<Prisma.CatalogTemplateInstallFindUniqueArgs["where"]>
  ) {
    return prisma.catalogTemplateInstall.findUnique({ where });
  },
  listServiceCategoryForPreviewTemplate(barbershopId: string) {
    return prisma.serviceCategory.findMany({
      where: { OR: [{ barbershopId }, { barbershopId: null }] },
      select: { name: true },
    });
  },
  listProductCategoryForPreviewTemplate(barbershopId: string) {
    return prisma.productCategory.findMany({ where: { barbershopId }, select: { name: true } });
  },
  listExpenseCategoryForPreviewTemplate(barbershopId: string) {
    return prisma.expenseCategory.findMany({
      where: { OR: [{ barbershopId }, { barbershopId: null }] },
      select: { name: true },
    });
  },
  listServiceForPreviewTemplate(barbershopId: string) {
    return prisma.service.findMany({ where: { barbershopId }, select: { name: true } });
  },
  listProductForPreviewTemplate(barbershopId: string) {
    return prisma.product.findMany({ where: { barbershopId }, select: { name: true } });
  },
  findBarbershopForInstallTemplate(barbershopId: string) {
    return prisma.barbershop.findUnique({ where: { id: barbershopId } });
  },
  findCatalogTemplateInstallForInstallTemplate({
    barbershopId,
    segment,
    templateVersion,
  }: {
    barbershopId: string;
    segment: import("@prisma/client").$Enums.BusinessSegment;
    templateVersion: string;
  }) {
    return prisma.catalogTemplateInstall.findUnique({
      where: { barbershopId_segment_version: { barbershopId, segment, version: templateVersion } },
    });
  },
  findBarbershopForStockAlerts(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { timezone: true },
    });
  },
  listExpired(baseWhere: Prisma.ProductWhereInput, todayISO: string) {
    return prisma.product.findMany({
      where: { ...baseWhere, expirationDate: { lt: new Date(todayISO) } },
      select: {
        id: true,
        name: true,
        stockQty: true,
        unit: true,
        unitLabel: true,
        expirationDate: true,
        lotNumber: true,
      },
      orderBy: { expirationDate: "asc" },
      take: 50,
    });
  },
  listExpiring({
    baseWhere,
    todayISO,
    effectiveDays,
  }: {
    baseWhere: Prisma.ProductWhereInput;
    todayISO: string;
    effectiveDays: number;
  }) {
    return prisma.product.findMany({
      where: {
        ...baseWhere,
        expirationDate: {
          gte: new Date(todayISO),
          lte: new Date(
            Date.UTC(
              ...(todayISO.split("-").map(Number) as [number, number, number]),
              effectiveDays
            )
          ),
        },
      },
      select: {
        id: true,
        name: true,
        stockQty: true,
        unit: true,
        unitLabel: true,
        expirationDate: true,
        lotNumber: true,
      },
      orderBy: { expirationDate: "asc" },
      take: 50,
    });
  },
};
