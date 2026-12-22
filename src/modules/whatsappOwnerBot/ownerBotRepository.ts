import { prisma } from "@/libs/prismaClient";
import { isStaffOnlyPhone, shopAllowsPhone, staffPhonesSelect } from "./authorizedPhones";
import type { OwnerBotActionStatus } from "@prisma/client";
import { sanitizeOwnerBotText, sanitizeOwnerBotValue } from "./ownerBotPrivacy";
import {
  maskOwnerBotPhone,
  sanitizeOwnerBotText as sanitizeAuditText,
  sanitizeOwnerBotValue as sanitizeAuditValue,
} from "./privacy";

/**
 * Acesso a dados do assistente. Fica isolado aqui para que o serviço de
 * conversa nunca dependa do Prisma diretamente (facilita testes).
 */

export class OwnerBotRepository {
  // ─── Estabelecimento e usuário ─────────────────────────────────────────────

  async findShop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        id: true,
        name: true,
        businessSegment: true,
        whatsapp: true,
        extraWhatsappNumbers: { select: { normalizedPhone: true, disconnectedAt: true } },
        users: staffPhonesSelect,
        active: true,
      },
    });
  }

  /**
   * Salões ativos cujo WhatsApp cadastrado é este número, cada um com o dono.
   * O banco pode ter o número formatado ou sem o 55, por isso a comparação
   * final é feita sobre o valor normalizado.
   */
  async findOwnerShopsByPhone(normalizedPhone: string) {
    const candidates = await prisma.barbershop.findMany({
      where: {
        active: true,
        OR: [
          { whatsapp: { endsWith: normalizedPhone.slice(-4) } },
          { extraWhatsappNumbers: { some: { normalizedPhone } } },
          { users: { some: { ...staffPhonesSelect.where, phone: normalizedPhone } } },
        ],
      },
      select: {
        id: true,
        whatsapp: true,
        extraWhatsappNumbers: { select: { normalizedPhone: true, disconnectedAt: true } },
        users: staffPhonesSelect,
      },
    });
    const shopIds = candidates
      .filter((shop) => shopAllowsPhone(shop, normalizedPhone))
      .map((shop) => shop.id);
    if (!shopIds.length) return [];

    const owners = await prisma.user.findMany({
      where: { role: "OWNER", active: true, barbershopId: { in: shopIds } },
      orderBy: { createdAt: "asc" },
      select: { id: true, barbershopId: true },
    });

    return shopIds.flatMap((barbershopId) => {
      const owner = owners.find((user) => user.barbershopId === barbershopId);
      return owner ? [{ barbershopId, userId: owner.id }] : [];
    });
  }

  async findUser(userId: string) {
    return prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, role: true, barbershopId: true, active: true },
    });
  }

  // ─── Códigos de vínculo ────────────────────────────────────────────────────

  /** Invalida os códigos pendentes anteriores do usuário (um código ativo só). */
  async invalidatePendingLinkCodes(userId: string): Promise<void> {
    await prisma.ownerBotLinkCode.updateMany({
      where: { userId, status: "PENDING" },
      data: { status: "EXPIRED" },
    });
  }

  async createLinkCode(data: {
    userId: string;
    barbershopId: string;
    codeHash: string;
    expiresAt: Date;
    ipAddress?: string | null;
  }) {
    return prisma.ownerBotLinkCode.create({
      data: {
        userId: data.userId,
        barbershopId: data.barbershopId,
        codeHash: data.codeHash,
        expiresAt: data.expiresAt,
        ipAddress: data.ipAddress ?? null,
      },
      select: { id: true, expiresAt: true },
    });
  }

  /** Código pendente mais recente com o hash informado. */
  async findPendingLinkCode(codeHash: string) {
    return prisma.ownerBotLinkCode.findFirst({
      where: { codeHash, status: "PENDING" },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        userId: true,
        barbershopId: true,
        codeHash: true,
        attempts: true,
        maxAttempts: true,
        expiresAt: true,
        createdAt: true,
      },
    });
  }

  async incrementLinkCodeAttempts(id: string): Promise<{ attempts: number; maxAttempts: number }> {
    const updated = await prisma.ownerBotLinkCode.update({
      where: { id },
      data: { attempts: { increment: 1 } },
      select: { attempts: true, maxAttempts: true },
    });
    if (updated.attempts >= updated.maxAttempts) {
      await prisma.ownerBotLinkCode.update({
        where: { id },
        data: { status: "FAILED" },
      });
    }
    return updated;
  }

  /**
   * Consome o código somente se ele ainda estiver PENDING (atômico): um
   * código já consumido por uma entrega concorrente não é consumido de novo.
   * Retorna true quando esta chamada fez o consumo.
   */
  async consumeLinkCode(id: string): Promise<boolean> {
    const result = await prisma.ownerBotLinkCode.updateMany({
      where: { id, status: "PENDING" },
      data: { status: "CONSUMED", consumedAt: new Date() },
    });
    return result.count > 0;
  }

  // ─── Vínculos ──────────────────────────────────────────────────────────────

  async findActiveLinksByPhone(normalizedPhone: string) {
    return prisma.ownerBotLink.findMany({
      where: {
        normalizedPhone,
        revokedAt: null,
        // Revalidação a cada leitura: dono desativado/rebaixado ou loja
        // inativa não mantém acesso só porque o vínculo não foi revogado.
        user: { active: true, role: "OWNER" },
        barbershop: { active: true },
      },
      orderBy: [{ linkedAt: "asc" }, { barbershop: { name: "asc" } }],
      select: {
        id: true,
        userId: true,
        barbershopId: true,
        normalizedPhone: true,
        linkedAt: true,
        lastSeenAt: true,
        user: {
          select: {
            id: true,
            name: true,
            role: true,
            active: true,
            permissions: true,
          },
        },
        barbershop: {
          select: {
            id: true,
            name: true,
            businessSegment: true,
            whatsapp: true,
            extraWhatsappNumbers: { select: { normalizedPhone: true, disconnectedAt: true } },
            users: staffPhonesSelect,
            active: true,
            timezone: true,
          },
        },
      },
    });
  }

  async findActiveLinksByUser(userId: string) {
    return prisma.ownerBotLink.findMany({
      where: {
        userId,
        revokedAt: null,
        user: { active: true, role: "OWNER" },
        barbershop: { active: true },
      },
      orderBy: [{ linkedAt: "asc" }, { barbershop: { name: "asc" } }],
      select: {
        id: true,
        barbershopId: true,
        normalizedPhone: true,
        linkedAt: true,
        lastSeenAt: true,
        barbershop: {
          select: {
            id: true,
            name: true,
            businessSegment: true,
            whatsapp: true,
            extraWhatsappNumbers: { select: { normalizedPhone: true, disconnectedAt: true } },
            users: staffPhonesSelect,
            active: true,
            timezone: true,
          },
        },
      },
    });
  }

  async findActiveLinkByPhoneAndShop(normalizedPhone: string, barbershopId: string) {
    return prisma.ownerBotLink.findFirst({
      where: { normalizedPhone, barbershopId, revokedAt: null },
      select: { id: true, userId: true, barbershopId: true, normalizedPhone: true },
    });
  }

  /**
   * Consome o código e cria o vínculo na mesma transação (com a revogação
   * dos vínculos de outros donos com o mesmo número). Se o código já foi
   * consumido por uma entrega concorrente, nada é criado e retorna false.
   */
  async createLinkConsumingCode(data: {
    codeId: string;
    userId: string;
    barbershopId: string;
    normalizedPhone: string;
  }): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const consumed = await tx.ownerBotLinkCode.updateMany({
        where: { id: data.codeId, status: "PENDING" },
        data: { status: "CONSUMED", consumedAt: new Date() },
      });
      if (consumed.count === 0) return false;
      await tx.ownerBotLink.updateMany({
        where: {
          normalizedPhone: data.normalizedPhone,
          revokedAt: null,
          userId: { not: data.userId },
        },
        data: { revokedAt: new Date() },
      });
      await tx.ownerBotLink.create({
        data: {
          userId: data.userId,
          barbershopId: data.barbershopId,
          normalizedPhone: data.normalizedPhone,
        },
      });
      return true;
    });
  }

  async createLink(data: { userId: string; barbershopId: string; normalizedPhone: string }) {
    return prisma.ownerBotLink.create({
      data: data,
      select: { id: true, userId: true, barbershopId: true, normalizedPhone: true },
    });
  }

  async revokeLink(id: string): Promise<void> {
    await prisma.ownerBotLink.update({
      where: { id },
      data: { revokedAt: new Date() },
    });
  }

  /** Revoga vínculos do MESMO número que pertencem a outro dono. */
  async revokeLinksOfOtherUsers(normalizedPhone: string, userId: string): Promise<number> {
    const result = await prisma.ownerBotLink.updateMany({
      where: { normalizedPhone, revokedAt: null, userId: { not: userId } },
      data: { revokedAt: new Date() },
    });
    return result.count;
  }

  /** Atualiza o último acesso no máximo uma vez por hora (evita UPDATE por mensagem). */
  async touchLink(id: string): Promise<void> {
    const cutoff = new Date(Date.now() - 60 * 60 * 1000);
    await prisma.ownerBotLink.updateMany({
      where: { id, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: cutoff } }] },
      data: { lastSeenAt: new Date() },
    });
  }

  // ─── Auditoria ─────────────────────────────────────────────────────────────

  async logAction(data: {
    barbershopId: string;
    userId?: string | null;
    phoneMasked?: string | null;
    action: string;
    status?: OwnerBotActionStatus;
    request?: unknown;
    result?: unknown;
    errorMessage?: string | null;
    commandId?: string | null;
    riskClass?: string | null;
    affectedIds?: string[];
    canUndo?: boolean;
  }): Promise<string> {
    const created = await prisma.ownerBotActionLog.create({
      data: {
        barbershopId: data.barbershopId,
        userId: data.userId ?? null,
        phoneMasked: data.phoneMasked ? maskOwnerBotPhone(data.phoneMasked) : null,
        action: data.action,
        status: data.status ?? "SUCCESS",
        request: sanitizeAuditValue(data.request ?? {}) as object,
        result: sanitizeAuditValue(data.result ?? null) as never,
        errorMessage: data.errorMessage
          ? sanitizeAuditText(data.errorMessage).slice(0, 300)
          : null,
        commandId: data.commandId ?? null,
        riskClass: data.riskClass ?? null,
        affectedIds: sanitizeAuditValue(data.affectedIds ?? []) as string[],
        canUndo: data.canUndo ?? false,
      },
      select: { id: true },
    });
    return created.id;
  }

  async listActionLogs(
    barbershopId: string,
    filters: {
      limit?: number;
      from?: Date;
      to?: Date;
      commandId?: string;
      riskClass?: string;
      status?: OwnerBotActionStatus;
    } = {}
  ) {
    const limit = Math.min(Math.max(filters.limit ?? 20, 1), 100);
    const logs = await prisma.ownerBotActionLog.findMany({
      where: {
        barbershopId,
        ...(filters.from || filters.to
          ? {
              createdAt: {
                ...(filters.from ? { gte: filters.from } : {}),
                ...(filters.to ? { lte: filters.to } : {}),
              },
            }
          : {}),
        ...(filters.commandId ? { commandId: filters.commandId } : {}),
        ...(filters.riskClass ? { riskClass: filters.riskClass } : {}),
        ...(filters.status ? { status: filters.status } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        action: true,
        status: true,
        phoneMasked: true,
        createdAt: true,
        request: true,
        result: true,
        errorMessage: true,
        commandId: true,
        riskClass: true,
        affectedIds: true,
        canUndo: true,
        undoneAt: true,
      },
    });

    // Proteção de leitura: registros históricos podem ter sido gravados
    // antes da política atual. A API nunca devolve PII completa.
    return logs.map((log) => ({
      ...log,
      phoneMasked: log.phoneMasked ? maskOwnerBotPhone(log.phoneMasked) : null,
      request: sanitizeAuditValue(log.request),
      result: sanitizeAuditValue(log.result),
      affectedIds: sanitizeAuditValue(log.affectedIds) as string[],
      errorMessage: log.errorMessage ? sanitizeAuditText(log.errorMessage) : null,
    }));
  }

  /** Marca a ação como desfeita (janela de 2 minutos após uma escrita). */
  async markActionUndone(id: string): Promise<void> {
    await prisma.ownerBotActionLog.update({
      where: { id },
      data: { undoneAt: new Date() },
    });
  }

  /** Última ação desfezível ainda dentro da janela. */
  async findUndoableAction(barbershopId: string, userId: string, since: Date) {
    return prisma.ownerBotActionLog.findFirst({
      where: {
        barbershopId,
        userId,
        canUndo: true,
        undoneAt: null,
        createdAt: { gte: since },
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        action: true,
        commandId: true,
        affectedIds: true,
        request: true,
        createdAt: true,
      },
    });
  }

  // ─── Preferências ──────────────────────────────────────────────────────────

  async getPreferences(barbershopId: string) {
    return prisma.ownerBotPreference.findUnique({ where: { barbershopId } });
  }

  async upsertPreferences(
    barbershopId: string,
    data: Partial<{
      enabled: boolean;
      blocked: boolean;
      blockedAt: Date | null;
      briefingEnabled: boolean;
      briefingTime: string;
      summaryEnabled: boolean;
      summaryTime: string;
      alertsEnabled: boolean;
      tipsEnabled: boolean;
      alertTypes: string[];
      tone: string;
      language: string;
      lastBriefingAt: Date | null;
      lastSummaryAt: Date | null;
    }>
  ) {
    return prisma.ownerBotPreference.upsert({
      where: { barbershopId },
      create: { barbershopId, ...data },
      update: data,
    });
  }

  /** Preferências de todos os salões com assistente ativo (para os jobs). */
  async listEnabledPreferences() {
    return prisma.ownerBotPreference.findMany({
      where: { enabled: true, blocked: false },
      // Teto defensivo: o push roda a cada poucos minutos e não pode
      // carregar a tabela inteira para a memória em crescimento.
      take: 1000,
      select: {
        barbershop: { select: { timezone: true } },
        barbershopId: true,
        briefingEnabled: true,
        briefingTime: true,
        summaryEnabled: true,
        summaryTime: true,
        alertsEnabled: true,
        alertTypes: true,
        tone: true,
        lastBriefingAt: true,
        lastSummaryAt: true,
      },
    });
  }

  /**
   * Destinatários de mensagens proativas e seus Respectivos atores.
   *
   * O `userId` é obrigatório para revalidar CPF/subscription no canal
   * proativo; um simples número não permite identificar o dono bloqueado.
   */
  async findActiveOwnerRecipientsByShop(barbershopId: string) {
    const links = await prisma.ownerBotLink.findMany({
      where: {
        barbershopId,
        revokedAt: null,
        // Push não pode entregar dados (agenda/financeiro) a dono
        // desativado ou rebaixado que ainda tenha vínculo não revogado.
        user: { active: true, role: "OWNER" },
        barbershop: { active: true },
      },
      orderBy: { linkedAt: "asc" },
      select: {
        normalizedPhone: true,
        userId: true,
        barbershop: {
          select: {
            whatsapp: true,
            extraWhatsappNumbers: { select: { normalizedPhone: true, disconnectedAt: true } },
            users: staffPhonesSelect,
          },
        },
      },
    });
    // Agenda e financeiro do dono não vão para telefone que é só de funcionário.
    return links
      .filter((link) => !link.barbershop || !isStaffOnlyPhone(link.barbershop, link.normalizedPhone))
      .map(({ normalizedPhone, userId }) => ({ normalizedPhone, userId }));
  }

  /** Compatibilidade para callers que só precisam do número. */
  async findActiveOwnerPhonesByShop(barbershopId: string) {
    const links = await this.findActiveOwnerRecipientsByShop(barbershopId);
    return links.map((link) => link.normalizedPhone);
  }

  /** Marca o envio do briefing/resumo do dia (evita duplicar no mesmo dia). */
  async markPushSent(barbershopId: string, kind: "briefing" | "summary", at: Date): Promise<void> {
    await prisma.ownerBotPreference.upsert({
      where: { barbershopId },
      create: {
        barbershopId,
        ...(kind === "briefing" ? { lastBriefingAt: at } : { lastSummaryAt: at }),
      },
      update: kind === "briefing" ? { lastBriefingAt: at } : { lastSummaryAt: at },
    });
  }

  // ─── Campanhas ─────────────────────────────────────────────────────────────

  async createCampaign(data: {
    barbershopId: string;
    userId: string;
    kind: string;
    audienceCount: number;
    messagePreview: string;
    recipientIds: string[];
  }) {
    return prisma.ownerBotCampaign.create({
      data: {
        barbershopId: data.barbershopId,
        userId: data.userId,
        kind: data.kind,
        audienceCount: data.audienceCount,
        messagePreview: sanitizeOwnerBotText(data.messagePreview),
        recipientIds: data.recipientIds.map((id) => sanitizeOwnerBotText(id)),
      },
      select: { id: true },
    });
  }

  async updateCampaign(
    id: string,
    data: { status?: string; sentCount?: number; sentAt?: Date }
  ): Promise<void> {
    await prisma.ownerBotCampaign.update({ where: { id }, data });
  }

  async listCampaigns(barbershopId: string, limit = 20) {
    return prisma.ownerBotCampaign.findMany({
      where: { barbershopId },
      orderBy: { createdAt: "desc" },
      take: Math.min(Math.max(limit, 1), 50),
      select: {
        id: true,
        kind: true,
        status: true,
        audienceCount: true,
        sentCount: true,
        messagePreview: true,
        createdAt: true,
        sentAt: true,
      },
    });
  }
}
