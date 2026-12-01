import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import type { z } from "zod";
import type {
  createPromotionSchema,
  updatePromotionSchema,
} from "./promotionSchema";

type CreateInput = z.infer<typeof createPromotionSchema>;
type UpdateInput = z.infer<typeof updatePromotionSchema>;

export type PromotionStatus = "DRAFT" | "ACTIVE" | "PAUSED" | "EXPIRED" | "EXHAUSTED";

export interface PromotionListItem {
  id: string;
  name: string;
  description: string | null;
  code: string | null;
  type: "PERCENT" | "FIXED";
  value: number;
  scope: "SERVICES" | "CATEGORIES" | "COMBOS" | "ALL";
  targetIds: string[];
  stackable: boolean;
  state: "DRAFT" | "ACTIVE" | "PAUSED" | null;
  /** Estado exibido (inclui EXPIRED/EXHAUSTED derivados). */
  status: PromotionStatus;
  weekdays: number[];
  startMinutes: number | null;
  endMinutes: number | null;
  firstAppointmentOnly: boolean;
  professionalIds: string[];
  channels: Array<"PUBLIC" | "OWNER">;
  maxUses: number | null;
  usedCount: number;
  perClientLimit: number;
  minPurchase: number | null;
  startAt: string;
  endAt: string;
  createdAt: string;
  updatedAt: string;
}

const select = {
  id: true,
  barbershopId: true,
  name: true,
  description: true,
  code: true,
  type: true,
  value: true,
  scope: true,
  targetIds: true,
  applicableServiceIds: true,
  stackable: true,
  state: true,
  isActive: true,
  weekdays: true,
  startMinutes: true,
  endMinutes: true,
  firstAppointmentOnly: true,
  professionalIds: true,
  channels: true,
  maxUses: true,
  usedCount: true,
  perClientLimit: true,
  minPurchase: true,
  startAt: true,
  endAt: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

type Row = {
  id: string;
  barbershopId: string;
  name: string | null;
  description: string | null;
  code: string | null;
  type: string;
  value: unknown;
  scope: string | null;
  targetIds: string[];
  applicableServiceIds: unknown;
  stackable: boolean;
  state: string | null;
  isActive: boolean;
  weekdays: number[];
  startMinutes: number | null;
  endMinutes: number | null;
  firstAppointmentOnly: boolean;
  professionalIds: string[];
  channels: string[];
  maxUses: number | null;
  usedCount: number;
  perClientLimit: number;
  minPurchase: unknown;
  startAt: Date;
  endAt: Date;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Estado exibido: o estado gravado + os derivados por data (expirada) e por
 * limite (esgotada). Nenhum job é necessário — é sempre calculado na leitura.
 */
export function derivePromotionStatus(row: {
  state: string | null;
  isActive: boolean;
  startAt: Date;
  endAt: Date;
  maxUses: number | null;
  usedCount: number;
}, now: Date = new Date()): PromotionStatus {
  const state = row.state ?? (row.isActive ? "ACTIVE" : "PAUSED");
  if (state === "DRAFT") return "DRAFT";
  if (state === "PAUSED") return "PAUSED";
  if (now.getTime() > row.endAt.getTime()) return "EXPIRED";
  if (row.maxUses !== null && row.usedCount >= row.maxUses) return "EXHAUSTED";
  return "ACTIVE";
}

export function mapPromotion(row: Row, now: Date = new Date()): PromotionListItem {
  const legacyTargets = Array.isArray(row.applicableServiceIds)
    ? (row.applicableServiceIds as string[])
    : [];
  const targets = row.targetIds && row.targetIds.length > 0 ? row.targetIds : legacyTargets;
  return {
    id: row.id,
    name: row.name ?? row.description ?? row.code ?? "Promoção",
    description: row.description,
    code: row.code,
    type: row.type === "FIXED" ? "FIXED" : "PERCENT",
    value: Number(row.value),
    scope: (row.scope as PromotionListItem["scope"]) ?? "SERVICES",
    targetIds: targets,
    stackable: row.stackable,
    state: (row.state as PromotionListItem["state"]) ?? null,
    status: derivePromotionStatus(
      {
        state: row.state,
        isActive: row.isActive,
        startAt: row.startAt,
        endAt: row.endAt,
        maxUses: row.maxUses,
        usedCount: row.usedCount,
      },
      now
    ),
    weekdays: row.weekdays ?? [],
    startMinutes: row.startMinutes,
    endMinutes: row.endMinutes,
    firstAppointmentOnly: row.firstAppointmentOnly,
    professionalIds: row.professionalIds ?? [],
    channels: (row.channels ?? []) as PromotionListItem["channels"],
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    perClientLimit: row.perClientLimit,
    minPurchase: row.minPurchase === null ? null : Number(row.minPurchase),
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class PromotionRepository {
  async list(
    barbershopId: string,
    filters: { status?: string; search?: string; scope?: string; includeDeleted?: boolean } = {}
  ): Promise<PromotionListItem[]> {
    const rows = await prisma.voucher.findMany({
      where: {
        barbershopId,
        ...(filters.includeDeleted ? {} : { deletedAt: null }),
      },
      select,
      orderBy: { createdAt: "desc" },
    });

    const now = new Date();
    const search = filters.search?.trim().toLowerCase();
    return rows
      .map((row) => mapPromotion(row as unknown as Row, now))
      .filter((item) => {
        if (filters.status && item.status !== filters.status) return false;
        if (filters.scope && item.scope !== filters.scope) return false;
        if (search) {
          const haystack = `${item.name} ${item.code ?? ""} ${item.description ?? ""}`.toLowerCase();
          if (!haystack.includes(search)) return false;
        }
        return true;
      });
  }

  async findById(id: string): Promise<PromotionListItem | null> {
    const row = await prisma.voucher.findUnique({ where: { id }, select });
    return row ? mapPromotion(row as unknown as Row) : null;
  }

  async findRawById(id: string): Promise<Row | null> {
    const row = await prisma.voucher.findUnique({ where: { id }, select });
    return (row as unknown as Row) ?? null;
  }

  async findByCode(barbershopId: string, code: string): Promise<Row | null> {
    const row = await prisma.voucher.findFirst({
      where: { barbershopId, code: { equals: code, mode: "insensitive" } },
      select,
    });
    return (row as unknown as Row) ?? null;
  }

  async codeExists(barbershopId: string, code: string, exceptId?: string): Promise<boolean> {
    const found = await prisma.voucher.findFirst({
      where: {
        barbershopId,
        code: { equals: code, mode: "insensitive" },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    return found !== null;
  }

  async create(
    barbershopId: string,
    data: CreateInput,
    userId: string | null
  ): Promise<PromotionListItem> {
    if (data.code) {
      if (await this.codeExists(barbershopId, data.code)) {
        throw new AppError("Já existe uma promoção com este cupom neste salão", 409);
      }
    }
    const row = await prisma.voucher.create({
      data: {
        barbershopId,
        code: data.code ?? null,
        name: data.name,
        description: data.description ?? null,
        type: data.type,
        value: data.value,
        minPurchase: data.minPurchase ?? null,
        maxUses: data.maxUses ?? null,
        perClientLimit: data.perClientLimit ?? 0,
        startAt: new Date(data.startAt),
        endAt: new Date(data.endAt),
        // `isActive` é o espelho legado de `state` (o legado do repo só sabe ler ele).
        isActive: data.state === "ACTIVE",
        state: data.state,
        scope: data.scope,
        targetIds: data.targetIds,
        stackable: data.stackable,
        weekdays: data.weekdays,
        startMinutes: data.startMinutes ?? null,
        endMinutes: data.endMinutes ?? null,
        firstAppointmentOnly: data.firstAppointmentOnly,
        professionalIds: data.professionalIds,
        channels: data.channels,
        createdById: userId,
        updatedById: userId,
      },
      select,
    });
    return mapPromotion(row as unknown as Row);
  }

  async update(
    id: string,
    barbershopId: string,
    data: UpdateInput,
    userId: string | null
  ): Promise<PromotionListItem> {
    const existing = await prisma.voucher.findUnique({ where: { id }, select });
    if (!existing) throw new AppError("Promoção não encontrada", 404);
    if (existing.barbershopId !== barbershopId) {
      throw new AppError("Promoção não pertence a este salão", 403);
    }
    if (data.code !== undefined && data.code) {
      if (await this.codeExists(barbershopId, data.code, id)) {
        throw new AppError("Já existe uma promoção com este cupom neste salão", 409);
      }
    }

    const nextState = data.state ?? (existing.state as UpdateInput["state"]) ?? null;
    const row = await prisma.voucher.update({
      where: { id },
      data: {
        ...(data.code !== undefined && { code: data.code }),
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.type !== undefined && { type: data.type }),
        ...(data.value !== undefined && { value: data.value }),
        ...(data.minPurchase !== undefined && { minPurchase: data.minPurchase }),
        ...(data.maxUses !== undefined && { maxUses: data.maxUses }),
        ...(data.perClientLimit !== undefined && { perClientLimit: data.perClientLimit ?? 0 }),
        ...(data.startAt !== undefined && { startAt: new Date(data.startAt) }),
        ...(data.endAt !== undefined && { endAt: new Date(data.endAt) }),
        ...(data.scope !== undefined && { scope: data.scope }),
        ...(data.targetIds !== undefined && { targetIds: data.targetIds }),
        ...(data.stackable !== undefined && { stackable: data.stackable }),
        ...(data.weekdays !== undefined && { weekdays: data.weekdays }),
        ...(data.startMinutes !== undefined && { startMinutes: data.startMinutes }),
        ...(data.endMinutes !== undefined && { endMinutes: data.endMinutes }),
        ...(data.firstAppointmentOnly !== undefined && {
          firstAppointmentOnly: data.firstAppointmentOnly,
        }),
        ...(data.professionalIds !== undefined && { professionalIds: data.professionalIds }),
        ...(data.channels !== undefined && { channels: data.channels }),
        ...(data.state !== undefined && {
          state: data.state,
          isActive: data.state === "ACTIVE",
        }),
        ...(nextState && existing.state !== nextState && { isActive: nextState === "ACTIVE" }),
        updatedById: userId,
      },
      select,
    });
    return mapPromotion(row as unknown as Row);
  }

  async setState(
    id: string,
    barbershopId: string,
    state: "ACTIVE" | "PAUSED",
    userId: string | null
  ): Promise<PromotionListItem> {
    const existing = await prisma.voucher.findUnique({ where: { id }, select });
    if (!existing) throw new AppError("Promoção não encontrada", 404);
    if (existing.barbershopId !== barbershopId) {
      throw new AppError("Promoção não pertence a este salão", 403);
    }
    const row = await prisma.voucher.update({
      where: { id },
      data: { state, isActive: state === "ACTIVE", updatedById: userId },
      select,
    });
    return mapPromotion(row as unknown as Row);
  }

  /** Soft delete: some das listagens, mas o histórico de uso permanece. */
  async softDelete(id: string, barbershopId: string, userId: string | null): Promise<void> {
    const existing = await prisma.voucher.findUnique({
      where: { id },
      select: { barbershopId: true, deletedAt: true },
    });
    if (!existing) throw new AppError("Promoção não encontrada", 404);
    if (existing.barbershopId !== barbershopId) {
      throw new AppError("Promoção não pertence a este salão", 403);
    }
    if (existing.deletedAt) return;
    await prisma.voucher.update({
      where: { id },
      data: { deletedAt: new Date(), state: "PAUSED", isActive: false, updatedById: userId },
    });
  }

  async listUsages(id: string, barbershopId: string) {
    const existing = await prisma.voucher.findUnique({
      where: { id },
      select: { barbershopId: true },
    });
    if (!existing) throw new AppError("Promoção não encontrada", 404);
    if (existing.barbershopId !== barbershopId) {
      throw new AppError("Promoção não pertence a este salão", 403);
    }
    const usages = await prisma.voucherUsage.findMany({
      where: { voucherId: id },
      orderBy: { usedAt: "desc" },
      take: 100,
      select: {
        id: true,
        clientId: true,
        appointmentId: true,
        discountAmount: true,
        usedAt: true,
        cancelledAt: true,
      },
    });
    return usages.map((usage) => ({
      id: usage.id,
      clientId: usage.clientId,
      appointmentId: usage.appointmentId,
      discountAmount: Number(usage.discountAmount),
      usedAt: usage.usedAt.toISOString(),
      cancelledAt: usage.cancelledAt ? usage.cancelledAt.toISOString() : null,
    }));
  }
}
