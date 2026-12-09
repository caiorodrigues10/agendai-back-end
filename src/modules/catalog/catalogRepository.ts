import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import type { z } from "zod";
import type {
  createVariationSchema,
  updateVariationSchema,
  createAddonSchema,
  updateAddonSchema,
  createComboSchema,
  updateComboSchema,
} from "./catalogSchema";

type CreateVariation = z.infer<typeof createVariationSchema>;
type UpdateVariation = z.infer<typeof updateVariationSchema>;
type CreateAddon = z.infer<typeof createAddonSchema>;
type UpdateAddon = z.infer<typeof updateAddonSchema>;
type CreateCombo = z.infer<typeof createComboSchema>;
type UpdateCombo = z.infer<typeof updateComboSchema>;

const variationSelect = {
  id: true,
  serviceId: true,
  name: true,
  price: true,
  avgTimeMinutes: true,
  isPublic: true,
  sortOrder: true,
  createdAt: true,
  service: { select: { id: true, name: true } },
} as const;

const addonSelect = {
  id: true,
  serviceId: true,
  name: true,
  price: true,
  avgTimeMinutes: true,
  isPublic: true,
  sortOrder: true,
  createdAt: true,
  service: { select: { id: true, name: true } },
} as const;

const comboSelect = {
  id: true,
  barbershopId: true,
  name: true,
  description: true,
  comboPrice: true,
  discountPercent: true,
  validFrom: true,
  validUntil: true,
  durationMinutes: true,
  eligibleProfessionalIds: true,
  deletedAt: true,
  isActive: true,
  sortOrder: true,
  createdAt: true,
  updatedAt: true,
  items: {
    select: {
      id: true,
      serviceId: true,
      variationId: true,
      sortOrder: true,
      originalPrice: true,
      discountedPrice: true,
      service: { select: { id: true, name: true } },
      variation: { select: { id: true, name: true, price: true } },
    },
    orderBy: { sortOrder: "asc" as const },
  },
} as const;

// ─── Variations ───────────────────────────────────────────────────

export class CatalogRepository {
  async listVariations(barbershopId: string, serviceId?: string, isPublic?: boolean) {
    return prisma.serviceVariation.findMany({
      where: {
        service: { barbershopId },
        ...(serviceId ? { serviceId } : {}),
        ...(isPublic !== undefined ? { isPublic } : {}),
      },
      select: variationSelect,
      orderBy: { sortOrder: "asc" },
    });
  }

  async findVariationById(id: string) {
    return prisma.serviceVariation.findUnique({ where: { id }, select: variationSelect });
  }

  /**
   * Dono (tenant) de uma variação — a variação não tem `barbershopId`; ele
   * vem do serviço ao qual ela pertence.
   */
  async findVariationTenant(id: string) {
    const row = await prisma.serviceVariation.findUnique({
      where: { id },
      select: { service: { select: { barbershopId: true } } },
    });
    return row?.service.barbershopId ?? null;
  }

  async createVariation(barbershopId: string, data: CreateVariation) {
    const service = await prisma.service.findUnique({
      where: { id: data.serviceId },
      select: { id: true, barbershopId: true },
    });
    if (!service) throw new AppError("Serviço não encontrado", 404);
    if (service.barbershopId !== barbershopId) throw new AppError("Acesso negado", 403);

    return prisma.serviceVariation.create({
      data: {
        serviceId: data.serviceId,
        name: data.name,
        price: data.price,
        avgTimeMinutes: data.avgTimeMinutes,
        isPublic: data.isPublic,
        sortOrder: data.sortOrder,
      },
      select: variationSelect,
    });
  }

  async updateVariation(id: string, data: UpdateVariation) {
    const existing = await prisma.serviceVariation.findUnique({ where: { id } });
    if (!existing) throw new AppError("Variação não encontrada", 404);

    return prisma.serviceVariation.update({
      where: { id },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.price !== undefined && { price: data.price }),
        ...(data.avgTimeMinutes !== undefined && { avgTimeMinutes: data.avgTimeMinutes }),
        ...(data.isPublic !== undefined && { isPublic: data.isPublic }),
        ...(data.sortOrder !== undefined && { sortOrder: data.sortOrder }),
      },
      select: variationSelect,
    });
  }

  async deleteVariation(id: string) {
    const existing = await prisma.serviceVariation.findUnique({ where: { id } });
    if (!existing) throw new AppError("Variação não encontrada", 404);
    await prisma.serviceVariation.delete({ where: { id } });
  }

  // ─── Addons ───────────────────────────────────────────────────────

  async listAddons(barbershopId: string, serviceId?: string, isPublic?: boolean) {
    return prisma.serviceAddon.findMany({
      where: {
        service: { barbershopId },
        ...(serviceId ? { serviceId } : {}),
        ...(isPublic !== undefined ? { isPublic } : {}),
      },
      select: addonSelect,
      orderBy: { sortOrder: "asc" },
    });
  }

  async findAddonById(id: string) {
    return prisma.serviceAddon.findUnique({ where: { id }, select: addonSelect });
  }

  /**
   * Dono (tenant) de um adicional — vem do serviço ao qual ele pertence.
   */
  async findAddonTenant(id: string) {
    const row = await prisma.serviceAddon.findUnique({
      where: { id },
      select: { service: { select: { barbershopId: true } } },
    });
    return row?.service.barbershopId ?? null;
  }

  async createAddon(barbershopId: string, data: CreateAddon) {
    const service = await prisma.service.findUnique({
      where: { id: data.serviceId },
      select: { id: true, barbershopId: true },
    });
    if (!service) throw new AppError("Serviço não encontrado", 404);
    if (service.barbershopId !== barbershopId) throw new AppError("Acesso negado", 403);

    return prisma.serviceAddon.create({
      data: {
        serviceId: data.serviceId,
        name: data.name,
        price: data.price,
        avgTimeMinutes: data.avgTimeMinutes,
        isPublic: data.isPublic,
        sortOrder: data.sortOrder,
      },
      select: addonSelect,
    });
  }

  async updateAddon(id: string, data: UpdateAddon) {
    const existing = await prisma.serviceAddon.findUnique({ where: { id } });
    if (!existing) throw new AppError("Addon não encontrado", 404);

    return prisma.serviceAddon.update({
      where: { id },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.price !== undefined && { price: data.price }),
        ...(data.avgTimeMinutes !== undefined && { avgTimeMinutes: data.avgTimeMinutes }),
        ...(data.isPublic !== undefined && { isPublic: data.isPublic }),
        ...(data.sortOrder !== undefined && { sortOrder: data.sortOrder }),
      },
      select: addonSelect,
    });
  }

  async deleteAddon(id: string) {
    const existing = await prisma.serviceAddon.findUnique({ where: { id } });
    if (!existing) throw new AppError("Addon não encontrado", 404);
    await prisma.serviceAddon.delete({ where: { id } });
  }

  // ─── Combos ───────────────────────────────────────────────────────

  async listCombos(barbershopId: string, isActive?: boolean) {
    return prisma.serviceCombo.findMany({
      where: {
        barbershopId,
        deletedAt: null,
        ...(isActive !== undefined ? { isActive } : {}),
      },
      select: comboSelect,
      orderBy: { sortOrder: "asc" },
    });
  }

  async findComboById(id: string) {
    return prisma.serviceCombo.findUnique({ where: { id }, select: comboSelect });
  }

  /**
   * Preço efetivo do combo, em centavos — **mesma regra do motor de preço**
   * (`pricingEngine.ts`): desconto percentual tem precedência sobre o preço
   * fixo; nunca abaixo de zero.
   */
  private effectiveComboCents(
    combo: { comboPrice: number; discountPercent: number | null },
    totalListCents: number
  ): number {
    if (combo.discountPercent !== null && combo.discountPercent !== undefined) {
      const discountCents = Math.round((totalListCents * combo.discountPercent) / 100);
      return Math.max(totalListCents - discountCents, 0);
    }
    return Math.max(Math.round(combo.comboPrice * 100), 0);
  }

  /**
   * Preços dos itens do combo — calculados no servidor.
   *
   * `originalPrice` é o preço de tabela do serviço; `discountedPrice` é a
   * parcela do preço do combo, rateada proporcionalmente ao preço de tabela.
   *
   * Devolve também `comboCents` — o **preço efetivo** do combo: no modo
   * percentual é Σ tabela − % (`effectiveComboCents`), que é o valor a gravar
   * em `comboPrice`; no modo fixo é o `comboPrice` recebido.
   */
  private async computeComboItems(
    barbershopId: string,
    items: Array<{ serviceId: string; variationId?: string | null; sortOrder?: number }>,
    combo: { comboPrice: number; discountPercent: number | null },
    db: Pick<typeof prisma, "service"> = prisma
  ) {
    const serviceIds = items.map((item) => item.serviceId);
    const services = await db.service.findMany({
      where: { id: { in: serviceIds }, barbershopId },
      select: { id: true, price: true },
    });
    const priceById = new Map(services.map((service) => [service.id, service.price]));
    const missing = serviceIds.filter((id) => !priceById.has(id));
    if (missing.length > 0) {
      throw new AppError("Um ou mais serviços do combo não pertencem a este salão", 400);
    }

    const totalList = items.reduce((acc, item) => acc + (priceById.get(item.serviceId) ?? 0), 0);
    const totalCents = Math.round(totalList * 100);
    const comboCents = this.effectiveComboCents(combo, totalCents);

    let distributed = 0;
    const computedItems = items.map((item, index) => {
      const original = priceById.get(item.serviceId) ?? 0;
      const originalCents = Math.round(original * 100);
      const share =
        totalCents > 0
          ? Math.round((comboCents * originalCents) / totalCents)
          : 0;
      distributed += share;
      // O resíduo de centavos vai para o último item (a soma tem de fechar).
      const isLast = index === items.length - 1;
      const finalShare = isLast ? share + (comboCents - distributed) : share;
      if (isLast) distributed = comboCents;
      return {
        serviceId: item.serviceId,
        variationId: item.variationId ?? null,
        sortOrder: item.sortOrder ?? 0,
        originalPrice: original,
        discountedPrice: finalShare / 100,
      };
    });
    return { items: computedItems, comboCents };
  }

  /**
   * Recalcula e grava os preços dos itens do combo — sempre no servidor.
   *
   * Roda dentro da transação do chamador: o rateio muda quando entra/sai um
   * serviço (a parcela de cada item é proporcional ao preço de tabela).
   * Devolve o preço efetivo em centavos (`null` quando não há itens) — no
   * modo percentual é ele que deve ser gravado em `comboPrice`.
   */
  private async repriceComboItems(
    tx: any,
    combo: { id: string; barbershopId: string; comboPrice: number; discountPercent: number | null }
  ): Promise<number | null> {
    const items = await tx.comboItem.findMany({
      where: { comboId: combo.id },
      orderBy: { sortOrder: "asc" },
      select: { id: true, serviceId: true, variationId: true, sortOrder: true },
    });
    if (items.length === 0) return null;

    const computed = await this.computeComboItems(
      combo.barbershopId,
      items.map((item: any) => ({
        serviceId: item.serviceId,
        variationId: item.variationId,
        sortOrder: item.sortOrder,
      })),
      { comboPrice: combo.comboPrice, discountPercent: combo.discountPercent },
      tx
    );

    for (const [index, item] of items.entries()) {
      const price = computed.items[index];
      if (!price) continue;
      await tx.comboItem.update({
        where: { id: item.id },
        data: { originalPrice: price.originalPrice, discountedPrice: price.discountedPrice },
      });
    }
    return computed.comboCents;
  }

  async createCombo(data: CreateCombo) {
    const computed = await this.computeComboItems(
      data.barbershopId,
      data.items,
      { comboPrice: data.comboPrice, discountPercent: data.discountPercent ?? null }
    );
    // Modo percentual: `comboPrice` é do SERVIDOR (Σ tabela − %) — o valor do
    // corpo do navegador é ignorado. No modo fixo, vale o preço enviado.
    const comboPrice =
      data.discountPercent !== null && data.discountPercent !== undefined
        ? computed.comboCents / 100
        : data.comboPrice;
    return prisma.serviceCombo.create({
      data: {
        barbershopId: data.barbershopId,
        name: data.name,
        description: data.description ?? null,
        comboPrice,
        discountPercent: data.discountPercent ?? null,
        validFrom: data.validFrom ? new Date(data.validFrom) : null,
        validUntil: data.validUntil ? new Date(data.validUntil) : null,
        durationMinutes: data.durationMinutes ?? null,
        eligibleProfessionalIds: data.eligibleProfessionalIds ?? [],
        isActive: data.isActive,
        sortOrder: data.sortOrder,
        items: { create: computed.items },
      },
      select: comboSelect,
    });
  }

  /**
   * Atualiza o combo — campos escalares **e** (opcionalmente) os itens.
   *
   * - Com `data.items`: os itens atuais são **substituídos** e precificados
   *   no servidor (`computeComboItems` — preço de tabela + rateio do preço
   *   efetivo). Serviço de outro salão ou repetido → 400, sem gravar nada.
   * - Sem `items`, mas com preço/percentual alterado: o rateio dos itens
   *   existentes é recalculado (`repriceComboItems`) — a soma das parcelas
   *   fecha com o preço do combo.
   * - **Modo percentual (`discountPercent` preenchido): `comboPrice` é do
   *   SERVIDOR** — Σ dos preços de tabela atuais − % (`effectiveComboCents`);
   *   o valor enviado no corpo do navegador é ignorado. No modo fixo (percent
   *   nulo), vale o `comboPrice` enviado.
   * - Itens novos sem `durationMinutes` no payload voltam a ser **derivados**
   *   dos serviços (a duração antiga seria a do combo anterior).
   *
   * Tudo numa transação: itens, preço e duração andam juntos.
   * `barbershopId` é o tenant da rota (quando informado) — os serviços
   * enviados precisam pertencer a ele.
   */
  async updateCombo(id: string, data: UpdateCombo, barbershopId?: string) {
    const existing = await prisma.serviceCombo.findUnique({ where: { id } });
    if (!existing) throw new AppError("Combo não encontrado", 404);

    const items = data.items;
    const tenantId = barbershopId ?? existing.barbershopId;
    const discountPercent =
      data.discountPercent !== undefined ? data.discountPercent : existing.discountPercent;
    /** Percentual ativo → o preço do combo é calculado pelo servidor. */
    const serverPriced = discountPercent !== null && discountPercent !== undefined;
    const priceChanged =
      (data.comboPrice !== undefined && data.comboPrice !== existing.comboPrice) ||
      (data.discountPercent !== undefined &&
        (data.discountPercent ?? null) !== existing.discountPercent);
    const dropDuration = items !== undefined && data.durationMinutes === undefined;
    /** Preço considerado no rateio: o do corpo (modo fixo), senão o atual. */
    const nextComboPrice = data.comboPrice ?? existing.comboPrice;

    return prisma.$transaction(async (tx: any) => {
      /** Preço do servidor em reais (só no modo percentual). */
      let serverComboPrice: number | undefined;
      let computedItems:
        | Array<{
            serviceId: string;
            variationId: string | null;
            sortOrder: number;
            originalPrice: number;
            discountedPrice: number;
          }>
        | undefined;

      if (items !== undefined) {
        const serviceIds = items.map((item) => item.serviceId);
        if (new Set(serviceIds).size !== serviceIds.length) {
          throw new AppError("Não repita o mesmo serviço no combo", 400);
        }
        // Calcula ANTES de apagar: se um serviço não pertencer ao salão,
        // a transação nem chega a mexer nos itens.
        const computed = await this.computeComboItems(
          tenantId,
          items,
          { comboPrice: nextComboPrice, discountPercent },
          tx
        );
        computedItems = computed.items;
        if (serverPriced) serverComboPrice = computed.comboCents / 100;
      } else if (priceChanged) {
        // Reprica os itens existentes; no modo percentual o retorno é o preço
        // efetivo (Σ tabela − %) — é ele que vai para `comboPrice`.
        const repriced = await this.repriceComboItems(tx, {
          id,
          barbershopId: existing.barbershopId,
          comboPrice: nextComboPrice,
          discountPercent,
        });
        if (serverPriced && repriced !== null) serverComboPrice = repriced / 100;
      }

      // Escalares primeiro; os itens são trocados em seguida e o retorno
      // relê o combo completo (com os itens novos) no fim da transação.
      await tx.serviceCombo.update({
        where: { id },
        data: {
          ...(data.name !== undefined && { name: data.name }),
          ...(data.description !== undefined && { description: data.description }),
          ...(data.comboPrice !== undefined && { comboPrice: data.comboPrice }),
          ...(data.discountPercent !== undefined && { discountPercent: data.discountPercent }),
          ...(data.validFrom !== undefined && {
            validFrom: data.validFrom ? new Date(data.validFrom) : null,
          }),
          ...(data.validUntil !== undefined && {
            validUntil: data.validUntil ? new Date(data.validUntil) : null,
          }),
          ...(dropDuration && { durationMinutes: null }),
          ...(data.durationMinutes !== undefined && {
            durationMinutes: data.durationMinutes,
          }),
          ...(data.eligibleProfessionalIds !== undefined && {
            eligibleProfessionalIds: data.eligibleProfessionalIds,
          }),
          ...(data.isActive !== undefined && { isActive: data.isActive }),
          ...(data.sortOrder !== undefined && { sortOrder: data.sortOrder }),
          // Por último: no modo percentual o preço do servidor prevalece
          // sobre o valor do corpo (spread posterior sobrescreve).
          ...(serverComboPrice !== undefined && { comboPrice: serverComboPrice }),
        },
        select: {
          id: true,
          barbershopId: true,
          comboPrice: true,
          discountPercent: true,
        },
      });

      if (computedItems !== undefined) {
        await tx.comboItem.deleteMany({ where: { comboId: id } });
        await tx.comboItem.createMany({
          data: computedItems.map((item) => ({ ...item, comboId: id })),
        });
      }

      return tx.serviceCombo.findUnique({ where: { id }, select: comboSelect });
    });
  }

  /** Soft delete: o combo sai das listagens, mas os agendamentos antigos ficam. */
  async deleteCombo(id: string) {
    const existing = await prisma.serviceCombo.findUnique({ where: { id } });
    if (!existing) throw new AppError("Combo não encontrado", 404);
    return prisma.serviceCombo.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
      select: comboSelect,
    });
  }

  /** Duplica a configuração do combo (inativo, para o dono revisar). */
  async duplicateCombo(id: string) {
    const existing = await prisma.serviceCombo.findUnique({ where: { id }, select: comboSelect });
    if (!existing) throw new AppError("Combo não encontrado", 404);
    return prisma.serviceCombo.create({
      data: {
        barbershopId: existing.barbershopId,
        name: `${existing.name} (cópia)`.slice(0, 100),
        description: existing.description,
        comboPrice: existing.comboPrice,
        discountPercent: existing.discountPercent,
        validFrom: existing.validFrom,
        validUntil: existing.validUntil,
        durationMinutes: existing.durationMinutes,
        eligibleProfessionalIds: existing.eligibleProfessionalIds,
        isActive: false,
        sortOrder: existing.sortOrder,
        items: {
          create: existing.items.map((item) => ({
            serviceId: item.serviceId,
            variationId: item.variationId,
            sortOrder: item.sortOrder,
            originalPrice: item.originalPrice,
            discountedPrice: item.discountedPrice,
          })),
        },
      },
      select: comboSelect,
    });
  }

  /**
   * Adiciona um serviço ao combo — o cliente envia **apenas ids**.
   *
   * Os preços (`originalPrice`/`discountedPrice`) são calculados no servidor:
   * o item novo entra com preço 0 e todos os itens são reprecificados na
   * mesma transação (o rateio é proporcional ao preço de tabela).
   */
  async addComboItem(
    comboId: string,
    item: { serviceId: string; variationId?: string | null; sortOrder?: number }
  ) {
    const combo = await prisma.serviceCombo.findUnique({
      where: { id: comboId },
      select: { id: true, barbershopId: true, comboPrice: true, discountPercent: true },
    });
    if (!combo) throw new AppError("Combo não encontrado", 404);

    return prisma.$transaction(async (tx: any) => {
      const created = await tx.comboItem.create({
        data: {
          comboId,
          serviceId: item.serviceId,
          variationId: item.variationId ?? null,
          sortOrder: item.sortOrder ?? 0,
          originalPrice: 0,
          discountedPrice: 0,
        },
        select: {
          id: true,
          comboId: true,
          serviceId: true,
          variationId: true,
          sortOrder: true,
          originalPrice: true,
          discountedPrice: true,
        },
      });

      await this.repriceComboItems(tx, combo);
      return created;
    });
  }

  /**
   * Remove um serviço do combo.
   *
   * `barbershopId` é o tenant do dono da rota: o item só sai do combo do
   * **mesmo** salão (o `comboId` do item é conferido antes do delete).
   */
  async removeComboItem(id: string, barbershopId: string) {
    const existing = await prisma.comboItem.findUnique({
      where: { id },
      select: { id: true, comboId: true },
    });
    if (!existing) throw new AppError("Item do combo não encontrado", 404);

    const combo = await prisma.serviceCombo.findUnique({
      where: { id: existing.comboId },
      select: { id: true, barbershopId: true, comboPrice: true, discountPercent: true },
    });
    if (!combo) throw new AppError("Combo não encontrado", 404);
    if (combo.barbershopId !== barbershopId) {
      throw new AppError("Acesso negado", 403);
    }

    await prisma.$transaction(async (tx: any) => {
      await tx.comboItem.delete({ where: { id } });
      // O rateio dos itens restantes muda (o total de tabela muda).
      await this.repriceComboItems(tx, combo);
    });
  }
}
