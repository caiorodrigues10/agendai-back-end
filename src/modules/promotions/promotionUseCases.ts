import type { z } from "zod";
import { AppError } from "@/shared/errors/AppError";
import { createAuditLog } from "@/shared/services/auditLogService";
import { assertOffersAvailable } from "@/shared/segments/offersPolicy";
import { PromotionRepository, type PromotionListItem } from "./promotionRepository";
import type {
  createPromotionSchema,
  updatePromotionSchema,
} from "./promotionSchema";

type CreateInput = z.infer<typeof createPromotionSchema>;
type UpdateInput = z.infer<typeof updatePromotionSchema>;

export interface PromotionActor {
  userId: string;
  role: string;
  barbershopId?: string | null;
}

/**
 * Regras do módulo "Promoções" (cupons e promoções automáticas).
 *
 * O storage é a tabela `vouchers` — o modelo `Voucher` do legado **estendido**
 * (não existe uma segunda tabela de cupons no produto). O legado continua
 * legível: `state` nulo = comportamento antigo, derivado de `isActive`.
 */
export class PromotionUseCases {
  private repo = new PromotionRepository();

  /** Resolve o salão do dono (MASTER_ADMIN pode agir em qualquer salão). */
  resolveBarbershopId(actor: PromotionActor, requested?: string): string {
    const resolved = actor.role === "MASTER_ADMIN" ? requested : actor.barbershopId ?? requested;
    if (!resolved) throw new AppError("barbershopId é obrigatório", 400);
    return resolved;
  }

  async list(
    actor: PromotionActor,
    barbershopId: string,
    filters: { status?: string; search?: string; scope?: string; includeDeleted?: boolean } = {}
  ): Promise<PromotionListItem[]> {
    const resolved = this.resolveBarbershopId(actor, barbershopId);
    await assertOffersAvailable(resolved);
    return this.repo.list(resolved, filters);
  }

  async get(actor: PromotionActor, barbershopId: string, id: string): Promise<PromotionListItem> {
    const resolved = this.resolveBarbershopId(actor, barbershopId);
    await assertOffersAvailable(resolved);
    const promotion = await this.repo.findById(id);
    if (!promotion) throw new AppError("Promoção não encontrada", 404);
    const raw = await this.repo.findRawById(id);
    if (!raw) throw new AppError("Promoção não encontrada", 404);
    if (raw.barbershopId !== resolved) {
      throw new AppError("Promoção não pertence a este salão", 403);
    }
    return promotion;
  }

  async create(
    actor: PromotionActor,
    barbershopId: string,
    data: CreateInput
  ): Promise<PromotionListItem> {
    const resolved = this.resolveBarbershopId(actor, barbershopId);
    await assertOffersAvailable(resolved);
    const promotion = await this.repo.create(resolved, data, actor.userId);
    await createAuditLog({
      userId: actor.userId,
      action: "promotion.created",
      resource: "promotion",
      resourceId: promotion.id,
      barbershopId: resolved,
      details: JSON.stringify({ name: promotion.name, code: promotion.code }),
    });
    return promotion;
  }

  async update(
    actor: PromotionActor,
    barbershopId: string,
    id: string,
    data: UpdateInput
  ): Promise<PromotionListItem> {
    const resolved = this.resolveBarbershopId(actor, barbershopId);
    await assertOffersAvailable(resolved);
    const promotion = await this.repo.update(id, resolved, data, actor.userId);
    await createAuditLog({
      userId: actor.userId,
      action: "promotion.updated",
      resource: "promotion",
      resourceId: promotion.id,
      barbershopId: resolved,
      details: JSON.stringify({ fields: Object.keys(data) }),
    });
    return promotion;
  }

  async setState(
    actor: PromotionActor,
    barbershopId: string,
    id: string,
    state: "ACTIVE" | "PAUSED"
  ): Promise<PromotionListItem> {
    const resolved = this.resolveBarbershopId(actor, barbershopId);
    await assertOffersAvailable(resolved);
    const promotion = await this.repo.setState(id, resolved, state, actor.userId);
    await createAuditLog({
      userId: actor.userId,
      action: state === "ACTIVE" ? "promotion.activated" : "promotion.paused",
      resource: "promotion",
      resourceId: promotion.id,
      barbershopId: resolved,
    });
    return promotion;
  }

  async remove(actor: PromotionActor, barbershopId: string, id: string): Promise<void> {
    const resolved = this.resolveBarbershopId(actor, barbershopId);
    await assertOffersAvailable(resolved);
    await this.repo.softDelete(id, resolved, actor.userId);
    await createAuditLog({
      userId: actor.userId,
      action: "promotion.deleted",
      resource: "promotion",
      resourceId: id,
      barbershopId: resolved,
    });
  }

  /** Duplica a configuração (sem código e em rascunho — o dono ajusta e ativa). */
  async duplicate(
    actor: PromotionActor,
    barbershopId: string,
    id: string
  ): Promise<PromotionListItem> {
    const resolved = this.resolveBarbershopId(actor, barbershopId);
    await assertOffersAvailable(resolved);
    const source = await this.repo.findRawById(id);
    if (!source) throw new AppError("Promoção não encontrada", 404);
    if (source.barbershopId !== resolved) {
      throw new AppError("Promoção não pertence a este salão", 403);
    }
    const created = await this.repo.create(
      resolved,
      {
        name: `${source.name ?? "Promoção"} (cópia)`.slice(0, 100),
        description: source.description,
        code: null,
        type: source.type === "FIXED" ? "FIXED" : "PERCENT",
        value: Number(source.value),
        scope: (source.scope as CreateInput["scope"]) ?? "ALL",
        targetIds: source.targetIds?.length ? source.targetIds : [],
        stackable: source.stackable,
        state: "DRAFT",
        startAt: source.startAt.toISOString(),
        endAt: source.endAt.toISOString(),
        weekdays: source.weekdays ?? [],
        startMinutes: source.startMinutes,
        endMinutes: source.endMinutes,
        firstAppointmentOnly: source.firstAppointmentOnly,
        professionalIds: source.professionalIds ?? [],
        channels: (source.channels ?? []) as CreateInput["channels"],
        maxUses: source.maxUses,
        perClientLimit: source.perClientLimit,
        minPurchase: source.minPurchase === null ? null : Number(source.minPurchase),
      },
      actor.userId
    );
    await createAuditLog({
      userId: actor.userId,
      action: "promotion.duplicated",
      resource: "promotion",
      resourceId: created.id,
      barbershopId: resolved,
      details: JSON.stringify({ from: id }),
    });
    return created;
  }

  async listUsages(actor: PromotionActor, barbershopId: string, id: string) {
    const resolved = this.resolveBarbershopId(actor, barbershopId);
    await assertOffersAvailable(resolved);
    return this.repo.listUsages(id, resolved);
  }
}
