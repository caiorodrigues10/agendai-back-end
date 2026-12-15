import { prisma } from "@/libs/prismaClient";
import type { Prisma, TaxInvoiceStatus } from "@prisma/client";

export interface InvoiceListFilters {
  /** Status do banco (o use case traduz os status do front). */
  statuses?: TaxInvoiceStatus[];
  createdFrom?: Date;
  createdTo?: Date;
  search?: string;
  skip: number;
  take: number;
}

export class InvoiceRepository {
  getSettings(barbershopId: string) {
    return prisma.taxInvoiceSettings.findUnique({ where: { barbershopId } });
  }

  upsertSettings(
    barbershopId: string,
    data: Omit<Prisma.TaxInvoiceSettingsUncheckedCreateInput, "barbershopId">
  ) {
    return prisma.taxInvoiceSettings.upsert({
      where: { barbershopId },
      create: { ...data, barbershopId },
      update: data,
    });
  }

  saveCertificate(
    barbershopId: string,
    data: { certificateEnc: string; certificatePasswordEnc: string; certificateFileName: string }
  ) {
    return prisma.taxInvoiceSettings.update({
      where: { barbershopId },
      data: { ...data, certificateUploadedAt: new Date() },
    });
  }

  /** Reserva atomicamente o próximo número sequencial e devolve o número reservado. */
  async reserveNumber(barbershopId: string): Promise<number> {
    const updated = await prisma.taxInvoiceSettings.update({
      where: { barbershopId },
      data: { nextNumber: { increment: 1 } },
      select: { nextNumber: true },
    });
    return updated.nextNumber - 1;
  }

  findByIdempotencyKey(barbershopId: string, idempotencyKey: string) {
    return prisma.taxInvoice.findUnique({
      where: { barbershopId_idempotencyKey: { barbershopId, idempotencyKey } },
    });
  }

  create(data: Prisma.TaxInvoiceUncheckedCreateInput) {
    return prisma.taxInvoice.create({ data });
  }

  findById(barbershopId: string, id: string) {
    return prisma.taxInvoice.findFirst({ where: { id, barbershopId } });
  }

  update(id: string, data: Prisma.TaxInvoiceUncheckedUpdateInput) {
    return prisma.taxInvoice.update({ where: { id }, data });
  }

  async list(barbershopId: string, f: InvoiceListFilters) {
    const where: Prisma.TaxInvoiceWhereInput = { barbershopId };
    if (f.statuses?.length) where.status = { in: f.statuses };
    if (f.createdFrom || f.createdTo) {
      where.createdAt = {
        ...(f.createdFrom ? { gte: f.createdFrom } : {}),
        ...(f.createdTo ? { lte: f.createdTo } : {}),
      };
    }
    if (f.search) {
      const digits = f.search.replace(/\D/g, "");
      where.OR = [
        { recipientName: { contains: f.search, mode: "insensitive" } },
        { number: { contains: f.search } },
        ...(digits ? [{ recipientDoc: { contains: digits } }] : []),
      ];
    }
    const [records, total] = await Promise.all([
      prisma.taxInvoice.findMany({ where, orderBy: { createdAt: "desc" }, skip: f.skip, take: f.take }),
      prisma.taxInvoice.count({ where }),
    ]);
    return { records, total };
  }

  /** Totais dos cards do topo da tela (independem dos filtros da listagem). */
  async summary(barbershopId: string, monthStart: Date) {
    const [issued, pendingCount, rejectedCount] = await Promise.all([
      prisma.taxInvoice.aggregate({
        where: { barbershopId, status: "AUTHORIZED", issuedAt: { gte: monthStart } },
        _sum: { serviceValue: true },
        _count: { _all: true },
      }),
      prisma.taxInvoice.count({ where: { barbershopId, status: { in: ["PENDING", "PROCESSING"] } } }),
      prisma.taxInvoice.count({ where: { barbershopId, status: { in: ["REJECTED", "ERROR"] } } }),
    ]);
    return {
      issuedMonthValue: Number(issued._sum.serviceValue ?? 0),
      issuedMonthCount: issued._count._all,
      pendingCount,
      rejectedCount,
    };
  }
}
