import { FastifyReply, FastifyRequest } from "fastify";
import { container } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { outreachProvisionBodySchema } from "../schemas/outreachSchemas";
import { parseEvolutionWebhook, verifyWebhookSecret } from "@/shared/services/evolutionWebhook";
import type {
  ICreateCampaignDTO,
  IImportLeadsInput,
  IListLeadsQuery,
  IListRecipientsQuery,
  IStartCampaignDTO,
} from "../dtos/IOutreachDTO";
import { CancelCampaignUseCase } from "../useCases/CancelCampaignUseCase";
import { CreateCampaignUseCase } from "../useCases/CreateCampaignUseCase";
import { GetCampaignUseCase } from "../useCases/GetCampaignUseCase";
import { GetOutreachOverviewUseCase } from "../useCases/GetOutreachOverviewUseCase";
import { HandleOutreachInboundUseCase } from "../useCases/HandleOutreachInboundUseCase";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";
import { ImportLeadsUseCase } from "../useCases/ImportLeadsUseCase";
import { ListCampaignsUseCase } from "../useCases/ListCampaignsUseCase";
import { ListLeadsUseCase } from "../useCases/ListLeadsUseCase";
import { ListRecipientsUseCase } from "../useCases/ListRecipientsUseCase";
import { OptOutLeadUseCase } from "../useCases/OptOutLeadUseCase";
import {
  FetchOutreachQrUseCase,
  GetOutreachInstanceStatusUseCase,
  LogoutOutreachInstanceUseCase,
  ProvisionOutreachInstanceUseCase,
} from "../useCases/OutreachInstanceUseCases";
import { PauseCampaignUseCase } from "../useCases/PauseCampaignUseCase";
import { PreviewMessageUseCase } from "../useCases/PreviewMessageUseCase";
import { ResumeCampaignUseCase } from "../useCases/ResumeCampaignUseCase";
import { StartCampaignUseCase } from "../useCases/StartCampaignUseCase";
import { hasOwnNumber, listOwnNumbers } from "../services/outreachNumbers";
import { applyConfirmation, logCampaignDelivery } from "../services/deliveryStatus";
import { saveManualStatus } from "../services/manualHistory";
import { handleConnectionEvent } from "../services/connectionLog";
import { markInboundSeen } from "../services/inboundRecovery";
import { webhookReason } from "../services/outreachLog";

const logger = getModuleLogger("outreach:controller");

const adminId = (request: FastifyRequest): string => (request.user as { id: string }).id;
const idParam = (request: FastifyRequest): string => (request.params as { id: string }).id;

function bearerToken(header: string | undefined): string | undefined {
  return header?.match(/^Bearer\s+(.+)$/i)?.[1];
}

/** Aba de número próprio. Recusa categoria sem número para nunca mexer no principal por engano. */
export async function channelOf(request: FastifyRequest): Promise<string | undefined> {
  const value = (request.query as { channel?: string } | undefined)?.channel;
  if (!value) return undefined;
  if (!(await hasOwnNumber(value))) throw new AppError("Esta categoria não tem número próprio", 404);
  return value;
}

/** Sem aba: o principal lista só o que não tem número próprio. */
async function scopeOf(request: FastifyRequest) {
  const channel = await channelOf(request);
  return channel ? { category: channel } : { excludeCategories: await listOwnNumbers() };
}

/** Traduz HTTP ↔ UseCase. Sem regra de negócio e sem acesso a banco. */
export class OutreachController {
  // ─── Visão geral e instância ───────────────────────────────────────────────
  async overview(request: FastifyRequest, reply: FastifyReply) {
    const data = await container.resolve(GetOutreachOverviewUseCase).execute(await channelOf(request));
    return reply.send({ success: true, data });
  }

  async instanceStatus(request: FastifyRequest, reply: FastifyReply) {
    const data = await container.resolve(GetOutreachInstanceStatusUseCase).execute(await channelOf(request));
    return reply.send({ success: true, data });
  }

  async instanceProvision(request: FastifyRequest, reply: FastifyReply) {
    const body = outreachProvisionBodySchema.parse(request.body ?? {});
    const data = await container.resolve(ProvisionOutreachInstanceUseCase).execute(body.phoneNumber, body.replacePending, await channelOf(request));
    return reply.send({ success: true, data });
  }

  async instanceQr(request: FastifyRequest, reply: FastifyReply) {
    const data = await container.resolve(FetchOutreachQrUseCase).execute(await channelOf(request));
    return reply.send({ success: true, data });
  }

  async instanceLogout(request: FastifyRequest, reply: FastifyReply) {
    const data = await container.resolve(LogoutOutreachInstanceUseCase).execute(await channelOf(request));
    return reply.send({ success: true, data });
  }

  // ─── Leads ─────────────────────────────────────────────────────────────────
  async importLeads(request: FastifyRequest, reply: FastifyReply) {
    const data = await container.resolve(ImportLeadsUseCase).execute(request.body as IImportLeadsInput);
    return reply.status(201).send({ success: true, data });
  }

  async listLeads(request: FastifyRequest, reply: FastifyReply) {
    const result = await container.resolve(ListLeadsUseCase).execute(
      request.query as IListLeadsQuery,
      (await channelOf(request)) ? await scopeOf(request) : undefined
    );
    return reply.send({ success: true, data: result.data, meta: result.meta });
  }

  async optOutLead(request: FastifyRequest, reply: FastifyReply) {
    const data = await container.resolve(OptOutLeadUseCase).execute(idParam(request));
    return reply.send({ success: true, data });
  }

  // ─── Campanhas ─────────────────────────────────────────────────────────────
  async createCampaign(request: FastifyRequest, reply: FastifyReply) {
    const data = await container
      .resolve(CreateCampaignUseCase)
      .execute(adminId(request), request.body as ICreateCampaignDTO);
    return reply.status(201).send({ success: true, data });
  }

  async previewMessage(request: FastifyRequest, reply: FastifyReply) {
    const body = request.body as { message: string; name?: string };
    const data = container.resolve(PreviewMessageUseCase).execute(body.message, body.name);
    return reply.send({ success: true, data });
  }

  async listCampaigns(request: FastifyRequest, reply: FastifyReply) {
    const query = request.query as { page: number; limit: number };
    const result = await container.resolve(ListCampaignsUseCase).execute(query.page, query.limit, await scopeOf(request));
    return reply.send({ success: true, data: result.data, meta: result.meta });
  }

  async getCampaign(request: FastifyRequest, reply: FastifyReply) {
    const data = await container.resolve(GetCampaignUseCase).execute(idParam(request));
    return reply.send({ success: true, data });
  }

  async listRecipients(request: FastifyRequest, reply: FastifyReply) {
    const result = await container
      .resolve(ListRecipientsUseCase)
      .execute(idParam(request), request.query as IListRecipientsQuery);
    return reply.send({ success: true, data: result.data, meta: result.meta });
  }

  async startCampaign(request: FastifyRequest, reply: FastifyReply) {
    const data = await container
      .resolve(StartCampaignUseCase)
      .execute(idParam(request), (request.body ?? {}) as IStartCampaignDTO);
    return reply.send({ success: true, data });
  }

  async pauseCampaign(request: FastifyRequest, reply: FastifyReply) {
    const body = (request.body ?? {}) as { reason?: string };
    const data = await container.resolve(PauseCampaignUseCase).execute(idParam(request), body.reason);
    return reply.send({ success: true, data });
  }

  async resumeCampaign(request: FastifyRequest, reply: FastifyReply) {
    const data = await container.resolve(ResumeCampaignUseCase).execute(idParam(request));
    return reply.send({ success: true, data });
  }

  async cancelCampaign(request: FastifyRequest, reply: FastifyReply) {
    const data = await container.resolve(CancelCampaignUseCase).execute(idParam(request));
    return reply.send({ success: true, data });
  }

  // ─── Webhook da Evolution (instância de divulgação) ────────────────────────
  async handleEvolutionWebhook(request: FastifyRequest, reply: FastifyReply) {
    const expected = process.env.EVOLUTION_WEBHOOK_SECRET?.trim();
    const provided =
      (request.headers["x-webhook-secret"] as string | undefined) ??
      (request.headers["x-evolution-webhook-secret"] as string | undefined) ??
      bearerToken(request.headers.authorization);

    if (!expected) {
      logger.error("EVOLUTION_WEBHOOK_SECRET não configurado — webhook de divulgação recusado");
      throw new AppError("Webhook não configurado", 503);
    }
    if (!verifyWebhookSecret(provided, expected)) {
      throw new AppError("Webhook inválido", 401);
    }

    const raw = (request.body ?? {}) as Record<string, unknown>;
    const updateData = (raw.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
    const eventName = String(raw.event ?? raw.eventType ?? "").toLowerCase();
    const updateStatus = String(updateData.status ?? "").toUpperCase();
    const providerId = String(updateData.keyId ?? updateData.messageId ?? "").trim();
    if (eventName === "connection.update") {
      const instanceName = String(raw.instance ?? updateData.instance ?? "");
      const processed = await handleConnectionEvent(instanceName, updateData);
      return reply.send({ success: true, data: { processed } });
    }
    if (eventName === "messages.update" && updateData.fromMe === true && providerId) {
      const repository = container.resolve<IOutreachCampaignRepository>("OutreachCampaignRepository");
      const reason = webhookReason(updateData);
      await saveManualStatus(providerId, updateStatus, reason);
      await logCampaignDelivery(providerId, updateStatus, reason);
      if (updateStatus === "ERROR") {
        const campaignId = await repository.markRecipientFailedByProviderId(
          providerId,
          `Evolution recusou a mensagem depois do envio: ${reason ?? "sem motivo informado"}`
        );
        if (campaignId) {
          await repository.refreshCounts(campaignId);
          logger.warn({ campaignId, providerId }, "Evolution recusou envio automático");
        }
      } else {
        const recovered = await applyConfirmation(providerId, updateStatus);
        if (recovered) await repository.refreshCounts(recovered);
      }
      return reply.send({ success: true, data: { processed: true, status: updateStatus } });
    }

    const event = parseEvolutionWebhook(request.body);
    if (event.type === "IGNORED") {
      return reply.send({ success: true, data: { ignored: event.reason } });
    }
    // Mensagem só-mídia (foto/áudio/documento) sem texto não é resposta:
    // não marca REPLIED nem dispara nada.
    if (!event.text.trim()) {
      return reply.send({ success: true, data: { ignored: "mensagem sem texto" } });
    }

    const data = await container.resolve(HandleOutreachInboundUseCase).execute({
      instanceName: event.instanceName ?? "",
      phone: event.phone,
      text: event.text,
    });
    await markInboundSeen(event.messageId);
    return reply.send({ success: true, data });
  }
}
