import { Prisma } from "@prisma/client";
export function accountingFilter(
  tenantId: string,
  start: Date,
  end: Date
): Prisma.TaxInvoiceWhereInput {
  return {
    barbershopId: tenantId,
    AND: [
      { OR: [{ externalId: null }, { NOT: { externalId: { startsWith: "SIM-" } } }] },
      {
        OR: [
          { fiscalSnapshot: { path: ["environment"], equals: "PRODUCTION" } },
          { fiscalSnapshot: { equals: Prisma.DbNull } },
        ],
      },
    ],
    OR: [
      { issuedAt: { gte: start, lt: end } },
      { canceledAt: { gte: start, lt: end } },
      { issuedAt: null, createdAt: { gte: start, lt: end } },
    ],
  };
}
