/// <reference types="vitest/globals" />

const mocks = vi.hoisted(() => ({
  barbershopFindUnique: vi.fn(),
  productFindMany: vi.fn(),
  productCount: vi.fn(),
  userFindUnique: vi.fn(),
  reservationFindMany: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    barbershop: { findUnique: mocks.barbershopFindUnique },
    product: { findMany: mocks.productFindMany, count: mocks.productCount },
    productReservation: { findMany: mocks.reservationFindMany },
    user: { findUnique: mocks.userFindUnique },
    $queryRaw: mocks.queryRaw,
  },
  Prisma: {
    sql: (strings: readonly string[], ...values: unknown[]) => ({ strings, values }),
    join: (values: unknown[]) => values,
  },
}));

import { ProductCatalogUseCase } from "./useCases/productUseCases";
import type { InventoryEngine } from "./infra/InventoryEngine";
import type { IStorageProvider } from "@/shared/container/providers/StorageProvider/IStorageProvider";

const SHOP = "00000000-0000-0000-0000-000000000001";
const PRODUCT = "00000000-0000-0000-0000-000000000002";
const OWNER = { id: "owner-1", role: "OWNER", barbershopId: SHOP };
const EMPLOYEE = { id: "emp-1", role: "EMPLOYEE", barbershopId: SHOP };

const future = () => new Date(Date.now() + 60 * 60 * 1000);
const past = () => new Date(Date.now() - 60 * 60 * 1000);

function productRow(over: Record<string, unknown> = {}) {
  return {
    id: PRODUCT,
    barbershopId: SHOP,
    name: "Shampoo hidratante",
    description: null,
    sku: null,
    barcode: null,
    imageUrl: null,
    unit: "UNIT",
    unitLabel: "un",
    salePrice: 40,
    averageCost: 10,
    stockQty: 5,
    minStock: 0,
    active: true,
    type: "RETAIL",
    trackStock: true,
    expirationDate: null,
    lotNumber: null,
    category: { id: "cat-1", name: "Cabelo" },
    ...over,
  };
}

function reservationRow(over: Record<string, unknown> = {}) {
  return {
    id: "res-1",
    productId: PRODUCT,
    quantity: 2,
    status: "RESERVED",
    expiresAt: future(),
    createdAt: new Date("2026-10-01T10:00:00.000Z"),
    customerName: "Ana Souza",
    whatsapp: "11988887777",
    ...over,
  };
}

function makeUseCase() {
  return new ProductCatalogUseCase(
    {} as unknown as InventoryEngine,
    {} as unknown as IStorageProvider,
  );
}

const QUERY = { page: 1, limit: 30 };

async function list(user: typeof OWNER, query: Record<string, unknown> = {}) {
  return makeUseCase().listProducts(SHOP, user, { ...QUERY, ...query } as never);
}

describe("ProductCatalogUseCase.listProducts — ativos, inativos e paginação", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.barbershopFindUnique.mockResolvedValue({ timezone: "America/Sao_Paulo" });
    mocks.productFindMany.mockResolvedValue([productRow()]);
    mocks.productCount.mockResolvedValue(1);
    mocks.reservationFindMany.mockResolvedValue([]);
    mocks.userFindUnique.mockResolvedValue({ permissions: [] });
  });

  it("active=true filtra no banco e conta só os ativos (total bate com a lista)", async () => {
    mocks.productCount.mockResolvedValue(22);

    const { total } = await list(OWNER, { active: "true", page: 2, limit: 10 });

    expect(mocks.productFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ barbershopId: SHOP, active: true }),
        skip: 10,
        take: 10,
      }),
    );
    expect(mocks.productCount).toHaveBeenCalledWith({
      where: expect.objectContaining({ barbershopId: SHOP, active: true }),
    });
    expect(total).toBe(22);
  });

  it("sem active devolve ativos e inativos, com ativos primeiro e depois por nome", async () => {
    await list(OWNER);

    const args = mocks.productFindMany.mock.calls[0][0] as { where: Record<string, unknown>; orderBy: unknown };
    expect(args.where).not.toHaveProperty("active");
    expect(args.orderBy).toEqual([{ active: "desc" }, { name: "asc" }]);
  });

  it("active=false lista só os inativos", async () => {
    await list(OWNER, { active: "false" });

    expect(mocks.productFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ active: false }) }),
    );
  });
});