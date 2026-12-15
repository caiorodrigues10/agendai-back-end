import { prisma } from "@/libs/prismaClient";
import type { Prisma, TaxInvoiceStatus } from "@prisma/client";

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

  async list(barbershopId: string, opts: { status?: TaxInvoiceStatus; skip: number; take: number }) {
    const where: Prisma.TaxInvoiceWhereInput = { barbershopId, ...(opts.status ? { status: opts.status } : {}) };
    const [records, total] = await Promise.all([
      prisma.taxInvoice.findMany({ where, orderBy: { createdAt: "desc" }, skip: opts.skip, take: opts.take }),
      prisma.taxInvoice.count({ where }),
    ]);
    return { records, total };
  }
}
