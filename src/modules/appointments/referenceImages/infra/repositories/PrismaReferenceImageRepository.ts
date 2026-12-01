import { prisma } from "@/libs/prismaClient";
import type {
  IReferenceImageRecord,
  ReferenceImageStatus,
} from "../../dtos/IReferenceImageDTO";
import type {
  IAttachReferenceImagesInput,
  ICreateReferenceImageInput,
  IReferenceImageRepository,
} from "../../repositories/IReferenceImageRepository";

/**
 * Projeção da linha — nunca inclui `publicUrl` porque não existe coluna de
 * URL: o banco guarda só o `publicId` do asset privado.
 */
const rowSelect = {
  id: true,
  appointmentId: true,
  barbershopId: true,
  publicId: true,
  caption: true,
  width: true,
  height: true,
  bytes: true,
  format: true,
  status: true,
  uploadedBy: true,
  uploadSessionId: true,
  uploadPhone: true,
  uploadTokenHash: true,
  expiresAt: true,
  deletedAt: true,
  createdAt: true,
} as const;

type Row = {
  id: string;
  appointmentId: string | null;
  barbershopId: string;
  publicId: string;
  caption: string | null;
  width: number;
  height: number;
  bytes: number;
  format: string;
  status: ReferenceImageStatus;
  uploadedBy: string;
  uploadSessionId: string | null;
  uploadPhone: string | null;
  uploadTokenHash: string | null;
  expiresAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
};

function mapRow(row: Row): IReferenceImageRecord {
  return {
    id: row.id,
    appointmentId: row.appointmentId,
    barbershopId: row.barbershopId,
    publicId: row.publicId,
    caption: row.caption,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    format: row.format,
    status: row.status,
    uploadedBy: row.uploadedBy === "STAFF" ? "STAFF" : "PUBLIC",
    uploadSessionId: row.uploadSessionId,
    uploadPhone: row.uploadPhone,
    uploadTokenHash: row.uploadTokenHash,
    expiresAt: row.expiresAt,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
  };
}

/**
 * Repositório Prisma das imagens de referência.
 *
 * Isolamento multi-tenant em duas camadas:
 *  1. **aplicação** — todo `where` carrega `barbershopId` (o `findById` cru,
 *     usado só depois de uma checagem de posse, filtra por salão também);
 *  2. **Postgres** — RLS `tenant_isolation` (FORCE) na tabela.
 */
export class PrismaReferenceImageRepository implements IReferenceImageRepository {
  async create(data: ICreateReferenceImageInput): Promise<IReferenceImageRecord> {
    const row = await prisma.appointmentReferenceImage.create({
      data: {
        barbershopId: data.barbershopId,
        publicId: data.publicId,
        caption: data.caption,
        width: data.width,
        height: data.height,
        bytes: data.bytes,
        format: data.format,
        status: "PENDING",
        uploadedBy: data.uploadedBy,
        uploadSessionId: data.uploadSessionId,
        uploadPhone: data.uploadPhone,
        uploadTokenHash: data.uploadTokenHash,
        expiresAt: data.expiresAt,
      },
      select: rowSelect,
    });
    return mapRow(row);
  }

  async findById(id: string): Promise<IReferenceImageRecord | null> {
    const row = await prisma.appointmentReferenceImage.findUnique({
      where: { id },
      select: rowSelect,
    });
    return row ? mapRow(row) : null;
  }

  async findManyByIds(
    barbershopId: string,
    ids: string[]
  ): Promise<IReferenceImageRecord[]> {
    if (!ids.length) return [];
    const rows = await prisma.appointmentReferenceImage.findMany({
      where: { id: { in: ids }, barbershopId },
      select: rowSelect,
    });
    return rows.map(mapRow);
  }

  async listByAppointment(
    barbershopId: string,
    appointmentId: string
  ): Promise<IReferenceImageRecord[]> {
    const rows = await prisma.appointmentReferenceImage.findMany({
      where: { barbershopId, appointmentId, status: "ATTACHED" },
      orderBy: { createdAt: "asc" },
      select: rowSelect,
    });
    return rows.map(mapRow);
  }

  async attach(input: IAttachReferenceImagesInput): Promise<number> {
    if (!input.imageIds.length) return 0;
    const result = await prisma.appointmentReferenceImage.updateMany({
      where: {
        id: { in: input.imageIds },
        barbershopId: input.barbershopId,
        status: "PENDING",
        appointmentId: null,
      },
      data: {
        appointmentId: input.appointmentId,
        status: "ATTACHED",
        // Vinculada: a expiração de órfã deixa de valer; a retenção passa a
        // contar a partir da conclusão do atendimento.
        expiresAt: null,
      },
    });
    return result.count;
  }

  async markDeleted(barbershopId: string, id: string): Promise<void> {
    await prisma.appointmentReferenceImage.updateMany({
      where: { id, barbershopId },
      data: { status: "DELETED", deletedAt: new Date(), expiresAt: null },
    });
  }

  async updateCaption(
    barbershopId: string,
    id: string,
    caption: string | null
  ): Promise<void> {
    await prisma.appointmentReferenceImage.updateMany({
      where: { id, barbershopId, status: "PENDING" },
      data: { caption },
    });
  }

  async findSession(
    barbershopId: string,
    uploadSessionId: string
  ): Promise<IReferenceImageRecord | null> {
    const row = await prisma.appointmentReferenceImage.findFirst({
      where: { barbershopId, uploadSessionId },
      orderBy: { createdAt: "asc" },
      select: rowSelect,
    });
    return row ? mapRow(row) : null;
  }

  async findExpiredOrphans(
    now: Date,
    limit: number
  ): Promise<IReferenceImageRecord[]> {
    const rows = await prisma.appointmentReferenceImage.findMany({
      where: {
        status: "PENDING",
        appointmentId: null,
        expiresAt: { lte: now },
      },
      orderBy: { expiresAt: "asc" },
      take: limit,
      select: rowSelect,
    });
    return rows.map(mapRow);
  }

  async findRetentionDue(
    now: Date,
    retentionDays: number,
    limit: number
  ): Promise<IReferenceImageRecord[]> {
    const deadline = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
    const rows = await prisma.appointmentReferenceImage.findMany({
      where: {
        status: "ATTACHED",
        deletedAt: null,
        appointment: {
          completedAt: { not: null, lte: deadline },
        },
      },
      orderBy: { createdAt: "asc" },
      take: limit,
      select: rowSelect,
    });
    return rows.map(mapRow);
  }

  async findAttachedToCancelled(
    limit: number
  ): Promise<IReferenceImageRecord[]> {
    const rows = await prisma.appointmentReferenceImage.findMany({
      where: {
        status: "ATTACHED",
        deletedAt: null,
        appointment: { status: "CANCELLED" },
      },
      orderBy: { createdAt: "asc" },
      take: limit,
      select: rowSelect,
    });
    return rows.map(mapRow);
  }

  async countPendingByBarbershop(barbershopId: string): Promise<number> {
    return prisma.appointmentReferenceImage.count({
      where: { barbershopId, status: "PENDING" },
    });
  }

  async countPendingByPhone(barbershopId: string, phone: string): Promise<number> {
    return prisma.appointmentReferenceImage.count({
      where: { barbershopId, status: "PENDING", uploadPhone: phone },
    });
  }

  async findByStatus(
    status: ReferenceImageStatus,
    limit: number
  ): Promise<IReferenceImageRecord[]> {
    const rows = await prisma.appointmentReferenceImage.findMany({
      where: { status },
      orderBy: { createdAt: "asc" },
      take: limit,
      select: rowSelect,
    });
    return rows.map(mapRow);
  }
}
