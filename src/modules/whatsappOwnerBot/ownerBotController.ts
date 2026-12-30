import { z } from "zod";
import { FastifyRequest, FastifyReply } from "fastify";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";
import { OwnerBotRepository } from "./ownerBotRepository";
import {
  generateOwnerBotLinkCode,
  hashOwnerBotLinkCode,
  OWNER_BOT_LINK_CODE_TTL_MINUTES,
} from "./linkCode";
import { shopAllowsPhone } from "./authorizedPhones";
import { resolveOwnerBotPhone } from "./botPhone";
import { rememberOwnerNumber } from "@/shared/services/platformNumbers";
import {
  addExtraNumber,
  listDevices,
  removeExtraNumber,
  setNumberConnection,
} from "./extraNumbers";
import { getOwnerBotSegmentProfile } from "./segmentProfiles";
import { maskPhone } from "./messages";
import { sanitizeOwnerBotText } from "./privacy";
import { extractOwnerBotPhone } from "./commands/extractors";
import { isPlatformInstance, parseEvolutionWebhook, verifyWebhookSecret } from "./ownerBotWebhook";
import { enqueueOwnerBotMessage } from "@/shared/infra/queue/ownerBotQueue";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import {
  getOwnerBotPreferences,
  updateOwnerBotPreferences,
  type OwnerBotPreferences,
} from "./ownerBotPreferences";
import { buildOwnerBotSegmentCatalog, type OwnerBotCommandCatalog } from "./commands/catalog";
import { OWNER_BOT_COMMANDS } from "./commands/registry";
import {
  barbershopParamsSchema,
  ownerBotActionLogsQuerySchema,
  ownerBotPreferencesUpdateSchema,
} from "./ownerBotSchemas";
import type { OwnerBotActionStatus } from "@prisma/client";
import { ownerBotSafeLogError } from "./ownerBotPrivacy";

const logger = getModuleLogger("owner-bot:controller");

export class OwnerBotController {
  private repo = new OwnerBotRepository();

  /** Gera um código de vínculo de 6 caracteres (10 minutos, uso único). */
  async createLinkCode(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const { barbershopId } = request.params as { barbershopId: string };
    const resolvedBarbershopId = this.resolveBarbershopId(user, barbershopId);

    if (user.role !== "MASTER_ADMIN" && user.role !== "OWNER") {
      throw new AppError("Apenas o dono pode gerar o código de vínculo", 403);
    }

    const shop = await this.repo.findShop(resolvedBarbershopId);
    if (!shop) throw new AppError("Estabelecimento não encontrado", 404);

    const code = generateOwnerBotLinkCode();
    const expiresAt = new Date(Date.now() + OWNER_BOT_LINK_CODE_TTL_MINUTES * 60_000);

    await this.repo.invalidatePendingLinkCodes(user.id);
    await this.repo.createLinkCode({
      userId: user.id,
      barbershopId: resolvedBarbershopId,
      codeHash: hashOwnerBotLinkCode(code),
      expiresAt,
      ipAddress: request.ip ?? null,
    });

    reply.send({
      success: true,
      data: {
        code,
        expiresAt: expiresAt.toISOString(),
        expiresInSeconds: OWNER_BOT_LINK_CODE_TTL_MINUTES * 60,
      },
    });
  }

  /** Estado do vínculo + o que o assistente sabe fazer neste segmento. */
  async getStatus(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const { barbershopId } = request.params as { barbershopId: string };
    const resolvedBarbershopId = this.resolveBarbershopId(user, barbershopId);

    const shop = await this.repo.findShop(resolvedBarbershopId);
    if (!shop) throw new AppError("Estabelecimento não encontrado", 404);

    const links = await this.repo.findActiveLinksByUser(user.id);
    // Um vínculo de um telefone antigo do salão não conta mais.
    const link =
      links.find(
        (item) =>
          item.barbershopId === resolvedBarbershopId && shopAllowsPhone(shop, item.normalizedPhone)
      ) ?? null;

    const profile = getOwnerBotSegmentProfile(shop.businessSegment);
    const logs = await this.repo.listActionLogs(resolvedBarbershopId, { limit: 20 });
    const botPhone = await resolveOwnerBotPhone(resolvedBarbershopId);

    reply.send({
      success: true,
      data: {
        linked: Boolean(link),
        phoneMasked: link ? maskPhone(link.normalizedPhone) : null,
        linkedAt: link ? link.linkedAt.toISOString() : null,
        botPhone,
        shopPhoneMasked: shop.whatsapp ? maskPhone(shop.whatsapp) : null,
        highlights: profile.highlights,
        recentActions: logs.map((log) => ({
          id: log.id,
          action: log.action,
          status: log.status,
          createdAt: log.createdAt.toISOString(),
        })),
      },
    });
  }

  async listNumbers(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = this.resolveParams(request);
    reply.send({ success: true, data: await listDevices(barbershopId) });
  }

  async addNumber(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = this.resolveParams(request);
    const { phone } = z.object({ phone: z.string().max(30) }).parse(request.body);
    reply.status(201).send({ success: true, data: await addExtraNumber(barbershopId, phone) });
  }

  async setConnection(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = this.resolveParams(request);
    const { phone, connected } = z
      .object({ phone: z.string().max(15), connected: z.boolean() })
      .parse(request.body);
    await setNumberConnection(barbershopId, phone, connected);
    reply.send({ success: true, data: { connected } });
  }

  async removeNumber(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = this.resolveParams(request);
    const { numberId } = z.object({ numberId: z.string().uuid() }).parse(request.params);
    await removeExtraNumber(barbershopId, numberId);
    reply.send({ success: true, data: { removed: true } });
  }

  /** Preferências do assistente (briefing, resumo, alertas, tom, bloqueio). */
  async getPreferences(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = this.resolveParams(request);
    await this.requireShop(barbershopId);

    const prefs = await getOwnerBotPreferences(this.repo, barbershopId);
    reply.send({ success: true, data: this.toPreferencesDto(prefs) });
  }

  /** Atualiza preferências (upsert parcial). Bloqueio/desbloqueio via `blocked`. */
  async updatePreferences(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = this.resolveParams(request);
    await this.requireShop(barbershopId);

    const patch = ownerBotPreferencesUpdateSchema.parse(request.body ?? {});
    const prefs = await updateOwnerBotPreferences(this.repo, barbershopId, patch);
    reply.send({ success: true, data: this.toPreferencesDto(prefs) });
  }

  /** Catálogo de comandos do segmento (o que o assistente sabe fazer aqui). */
  async getCatalog(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = this.resolveParams(request);
    const shop = await this.requireShop(barbershopId);

    const catalog: OwnerBotCommandCatalog = buildOwnerBotSegmentCatalog(
      OWNER_BOT_COMMANDS,
      shop.businessSegment
    );
    reply.send({ success: true, data: catalog });
  }

  /** Auditoria paginada/filtrável das ações do assistente. */
  async listActionLogs(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = this.resolveParams(request);
    await this.requireShop(barbershopId);

    const query = ownerBotActionLogsQuerySchema.parse(request.query ?? {});
    const logs = await this.repo.listActionLogs(barbershopId, {
      limit: query.limit ?? 50,
      from: query.from,
      to: query.to,
      commandId: query.commandId,
      riskClass: query.riskClass,
      status: query.status as OwnerBotActionStatus | undefined,
    });

    reply.send({
      success: true,
      data: logs.map((log) => ({
        id: log.id,
        action: log.action,
        commandId: log.commandId,
        riskClass: log.riskClass,
        status: log.status,
        phoneMasked: log.phoneMasked,
        canUndo: log.canUndo,
        undoneAt: log.undoneAt ? log.undoneAt.toISOString() : null,
        errorMessage: log.errorMessage,
        createdAt: log.createdAt.toISOString(),
      })),
    });
  }

  /** Desvincula o número do dono do estabelecimento. */
  async unlink(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const { barbershopId } = request.params as { barbershopId: string };
    const resolvedBarbershopId = this.resolveBarbershopId(user, barbershopId);

    const links = await this.repo.findActiveLinksByUser(user.id);
    const link = links.find((item) => item.barbershopId === resolvedBarbershopId);
    if (link) await this.repo.revokeLink(link.id);

    reply.send({ success: true, data: { linked: false } });
  }

  /**
   * Webhook de entrada da Evolution (instância da plataforma).
   * Autenticado por segredo e enfileirado para processamento assíncrono.
   */
  async handleEvolutionWebhook(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const expected = process.env.EVOLUTION_WEBHOOK_SECRET?.trim();
    const provided =
      (request.headers["x-webhook-secret"] as string | undefined) ??
      (request.headers["x-evolution-webhook-secret"] as string | undefined) ??
      bearerToken(request.headers.authorization);

    if (!expected) {
      logger.error("EVOLUTION_WEBHOOK_SECRET não configurado — webhook recusado");
      throw new AppError("Webhook não configurado", 503);
    }
    if (!verifyWebhookSecret(provided, expected)) {
      throw new AppError("Webhook inválido", 401);
    }

    const event = parseEvolutionWebhook(request.body);
    if (event.type === "IGNORED") {
      logger.info({ reason: event.reason }, "Webhook do assistente ignorado");
      reply.send({ success: true, data: { ignored: event.reason } });
      return;
    }

    const platformSettings = await getPlatformWhatsAppSettings();
    if (!platformSettings.ownerBotGloballyEnabled) {
      logger.info("Webhook do assistente ignorado: desligado globalmente");
      reply.send({ success: true, data: { ignored: "assistente do dono desligado globalmente" } });
      return;
    }

    if (!isPlatformInstance(event.instanceName)) {
      logger.warn(
        { instanceName: event.instanceName },
        "Mensagem recebida em outra instância — ignorada"
      );
      reply.send({ success: true, data: { ignored: "instância não é a da plataforma" } });
      return;
    }

    await rememberOwnerNumber(event.phone, event.instanceName).catch((err) =>
      logger.warn({ err: ownerBotSafeLogError(err) }, "Número do dono não registrado")
    );

    try {
      const mentionedPhone = extractOwnerBotPhone(event.text);
      const jobData: Parameters<typeof enqueueOwnerBotMessage>[0] = {
        messageId: event.messageId,
        phone: event.phone,
        // A fila não recebe texto livre com PII. O telefone necessário à
        // operação segue em campo estruturado, com o TTL da própria fila.
        text: sanitizeOwnerBotText(event.text),
        ...(mentionedPhone ? { mentionedPhone } : {}),
        instanceName: event.instanceName,
      };
      if (event.media) jobData.media = event.media;
      if (event.sentAt) jobData.receivedAt = event.sentAt;
      if (event.remoteJid) jobData.remoteJid = event.remoteJid;
      await enqueueOwnerBotMessage(jobData);
      logger.info({ messageId: event.messageId }, "Mensagem do assistente enfileirada");
      reply.send({ success: true, data: { queued: true } });
    } catch (err) {
      logger.error({ err: ownerBotSafeLogError(err) }, "Fila do assistente indisponível");
      reply.header("Retry-After", "5");
      throw new AppError("Fila do WhatsApp temporariamente indisponível", 503);
    }
  }

  private resolveParams(request: FastifyRequest): { barbershopId: string } {
    const params = barbershopParamsSchema.parse(request.params ?? {});
    const user = request.user!;
    return {
      barbershopId: this.resolveBarbershopId(user, params.barbershopId),
    };
  }

  private async requireShop(barbershopId: string) {
    const shop = await this.repo.findShop(barbershopId);
    if (!shop) throw new AppError("Estabelecimento não encontrado", 404);
    return shop;
  }

  private toPreferencesDto(prefs: OwnerBotPreferences) {
    return {
      enabled: prefs.enabled,
      blocked: prefs.blocked,
      briefingEnabled: prefs.briefingEnabled,
      briefingTime: prefs.briefingTime,
      summaryEnabled: prefs.summaryEnabled,
      summaryTime: prefs.summaryTime,
      alertsEnabled: prefs.alertsEnabled,
      alertTypes: prefs.alertTypes,
      tone: prefs.tone,
      language: prefs.language,
    };
  }

  private resolveBarbershopId(
    user: { role: string; barbershopId?: string | null },
    barbershopId: string
  ): string {
    if (user.role === "MASTER_ADMIN") return barbershopId;
    if (!user.barbershopId) throw new AppError("Usuário não vinculado a nenhum salão", 400);
    if (user.barbershopId !== barbershopId) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }
    return user.barbershopId;
  }
}

function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : undefined;
}

/** Telefone do dono em formato internacional (usado pelo front no link wa.me). */
export function ownerBotPhoneForLink(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const normalized = normalizeWhatsAppPhone(phone);
  return normalized || null;
}
