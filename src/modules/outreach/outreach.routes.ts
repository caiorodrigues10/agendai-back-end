import { getFunnel, saveMinLevel } from "./services/funnel";
import { getFinderStatus, rootFromLink, saveReceitaLink } from "./services/receitaImport";
import { getCategoryLimit, saveCategoryLimit } from "./services/categoryLimit";
import { loadOutreachConfig, saveSchedule, getSavedSchedule, removeSchedule } from "./services/numberLimit";
import { deleteCampaign } from "./services/deleteCampaign";
import { wakeBlockedCampaigns } from "./services/wakeCampaigns";
import { startOfLocalDay } from "./services/outreachConfig";
import type { IOutreachCampaignRepository } from "./repositories/IOutreachCampaignRepository";
import { z } from "zod";
import { manualSendSchema, sendManual } from "./services/manualSend";
import { getManualHistory, saveManualStatus } from "./services/manualHistory";
import { getNumbersSummary } from "./services/numbersSummary";
import { getConnectionLog } from "./services/connectionLog";
import { classify, listErrors, reportError } from "./services/errorLog";
import { listHealth } from "./services/health";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import { FastifyInstance } from "fastify";
import { authenticate } from "@/shared/infra/http/middlewares/authenticate";
import { authorize } from "@/shared/infra/http/middlewares/authorize";
import { setRlsContext } from "@/shared/infra/http/middlewares/setRlsContext";
import { verifyInternalAdmin } from "@/shared/infra/http/middlewares/verifyInternalAdmin";
import { requireInternalPermission } from "@/shared/infra/http/middlewares/requireInternalPermission";
import { validateSchema } from "@/shared/infra/http/middlewares/validateSchema";
import { INTERNAL_PERMISSIONS } from "@/modules/admin/internalPermissions";
import { assertNoRunningCampaign, disableOwnNumber, enableOwnNumber, activateCategory, categoryIdSchema, listOutreachCategories, getOutreachSettings, outreachSettingsSchema, saveOutreachSettings } from "./services/outreachSettings";
import { hasOwnNumber } from "./services/outreachNumbers";
import { container } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { LogoutOutreachInstanceUseCase } from "./useCases/OutreachInstanceUseCases";
import { loadPresentationImage } from "@/shared/container/providers/OutreachWhatsAppProvider/implementations/EvolutionOutreachWhatsAppProvider";
import { getQueueView, retryRecipient, sendTest, testSendSchema } from "./services/outreachQueueView";
import { channelOf, OutreachController } from "./controllers/OutreachController";
import {
  outreachCampaignBodySchema,
  outreachIdParamsSchema,
  outreachImportLeadsBodySchema,
  outreachListLeadsQuerySchema,
  outreachPaginationQuerySchema,
  outreachPauseBodySchema,
  outreachPreviewBodySchema,
  outreachProvisionBodySchema,
  outreachRecipientsQuerySchema,
  outreachStartBodySchema,
} from "./schemas/outreachSchemas";

/**
 * Divulgação da plataforma — painel master (/api/admin/outreach/*) e webhook
 * da instância dedicada (/api/webhooks/evolution/outreach).
 *
 * Reaproveita as permissões internas de WhatsApp (leitura / gestão).
 */
export async function outreachRoutes(app: FastifyInstance) {
  const controller = new OutreachController();

  // Falhas do servidor e do webhook vão para o painel. Erros de preenchimento (4xx) ficam de fora.
  app.addHook("onError", async (request, _reply, error) => {
    const webhook = request.url.includes("/webhooks/");
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (!webhook && status < 500) return;
    const route = request.url.split("?")[0];
    await reportError(classify(error, webhook ? "webhook" : "servidor"), `${route}: ${error.message}`);
  });

  const base = [authenticate, authorize(["MASTER_ADMIN"]), verifyInternalAdmin, setRlsContext];
  const read = [...base, requireInternalPermission(INTERNAL_PERMISSIONS.WHATSAPP_READ)];
  const manage = [...base, requireInternalPermission(INTERNAL_PERMISSIONS.WHATSAPP_MANAGE)];

  const limit = (req: { query: unknown }) =>
    z.object({ limit: z.coerce.number().int().min(1).max(5_000).default(50) }).parse(req.query).limit;

  // Webhook da Evolution — sem usuário, autenticado por segredo.
  app.post("/webhooks/evolution/outreach", controller.handleEvolutionWebhook.bind(controller));

  // Visão geral + instância dedicada
  app.get("/admin/outreach/overview", { preHandler: read }, controller.overview.bind(controller));
  app.get("/admin/outreach/instance", { preHandler: read }, controller.instanceStatus.bind(controller));
  app.post(
    "/admin/outreach/instance/provision",
    { preHandler: [...manage, validateSchema(outreachProvisionBodySchema, "body")] },
    controller.instanceProvision.bind(controller)
  );
  app.get("/admin/outreach/instance/qr", { preHandler: manage }, controller.instanceQr.bind(controller));
  app.post("/admin/outreach/instance/logout", { preHandler: manage }, controller.instanceLogout.bind(controller));

  // Mensagens e fotos do bot
  const category = (req: { query: unknown }) => categoryIdSchema.parse((req.query as { category?: string }).category);
  app.get("/admin/outreach/categories", { preHandler: read }, async (_req, reply) => {
    return reply.send({ success: true, data: await listOutreachCategories() });
  });
  app.post("/admin/outreach/categories/:category/activate", { preHandler: manage }, async (req, reply) => {
    await activateCategory(categoryIdSchema.parse((req.params as { category: string }).category));
    return reply.send({ success: true, data: null });
  });
  // Número próprio por categoria
  app.post("/admin/outreach/numbers/:category", { preHandler: manage }, async (req, reply) => {
    await enableOwnNumber(categoryIdSchema.parse((req.params as { category: string }).category));
    return reply.send({ success: true, data: null });
  });
  app.delete("/admin/outreach/numbers/:category", { preHandler: manage }, async (req, reply) => {
    const id = categoryIdSchema.parse((req.params as { category: string }).category);
    if (!(await hasOwnNumber(id))) throw new AppError("Esta categoria não tem número próprio", 404);
    await assertNoRunningCampaign(id);
    await container.resolve(LogoutOutreachInstanceUseCase).execute(id);
    await disableOwnNumber(id);
    return reply.send({ success: true, data: null });
  });
  app.get("/admin/outreach/settings", { preHandler: read }, async (req, reply) =>
    reply.send({ success: true, data: await getOutreachSettings(category(req)) })
  );
  app.get("/admin/outreach/settings/default-image", { preHandler: read }, async (_req, reply) =>
    reply.send({ success: true, data: { image: await loadPresentationImage() } })
  );
  app.put(
    "/admin/outreach/settings",
    { bodyLimit: 12_000_000, preHandler: [...manage, validateSchema(outreachSettingsSchema, "body")] },
    async (req, reply) =>
      reply.send({ success: true, data: await saveOutreachSettings(outreachSettingsSchema.parse(req.body), category(req)) })
  );

  // Robô de contatos: progresso e endereço da base da Receita
  app.get("/admin/outreach/finder", { preHandler: read }, async (_req, reply) =>
    reply.send({ success: true, data: await getFinderStatus() })
  );
  app.put("/admin/outreach/finder", { preHandler: manage }, async (req, reply) => {
    const { link } = z.object({ link: z.string().max(300) }).parse(req.body);
    if (!rootFromLink(link)) throw new AppError("Cole o link de compartilhamento de arquivos.receitafederal.gov.br", 422);
    await saveReceitaLink(link.trim());
    return reply.send({ success: true, data: await getFinderStatus() });
  });

  // Funil: quantos contatos por nível e qual nível recebe mensagem
  app.get("/admin/outreach/funnel", { preHandler: read }, async (req, reply) => {
    const channel = await channelOf(req);
    return reply.send({ success: true, data: await getFunnel(channel) });
  });
  app.put("/admin/outreach/funnel", { preHandler: manage }, async (req, reply) => {
    const { minLevel } = z.object({ minLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]) }).parse(req.body);
    await saveMinLevel(minLevel);
    await wakeBlockedCampaigns();
    return reply.send({ success: true, data: await getFunnel(await channelOf(req)) });
  });

  // Limite diário por categoria
  const limitView = async (id: string) => {
    const cfg = await loadOutreachConfig(id);
    const sentToday = await container
      .resolve<IOutreachCampaignRepository>("OutreachCampaignRepository")
      .countSentSince(startOfLocalDay(new Date(), cfg), { category: id });
    return { limit: await getCategoryLimit(id), sentToday, effectiveLimit: cfg.dailyLimit };
  };
  app.get("/admin/outreach/category-limit", { preHandler: read }, async (req, reply) =>
    reply.send({ success: true, data: await limitView(category(req)) })
  );
  app.put("/admin/outreach/category-limit", { preHandler: manage }, async (req, reply) => {
    const { limit: daily } = z.object({ limit: z.number().int().min(0).max(1_000).nullable() }).parse(req.body);
    await saveCategoryLimit(category(req), daily);
    await wakeBlockedCampaigns();
    return reply.send({ success: true, data: await limitView(category(req)) });
  });

  const scheduleSchema = z
    .object({
      windowStartHour: z.number().int().min(0).max(23),
      windowEndHour: z.number().int().min(1).max(24),
      sendDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    })
    .refine((s) => s.windowEndHour > s.windowStartHour, { message: "O fim precisa ser depois do início" });
  // Sem ?category é o horário geral.
  const scheduleOf = (req: { query: unknown }) => {
    const value = (req.query as { category?: string }).category;
    return value ? categoryIdSchema.parse(value) : undefined;
  };
  const scheduleView = async (id?: string) => {
    const cfg = await loadOutreachConfig(id);
    const own = id ? Boolean(await getSavedSchedule(id)) : false;
    return { own, windowStartHour: cfg.windowStartHour, windowEndHour: cfg.windowEndHour, sendDays: cfg.sendDays };
  };
  app.get("/admin/outreach/schedule", { preHandler: read }, async (req, reply) =>
    reply.send({ success: true, data: await scheduleView(scheduleOf(req)) })
  );
  app.put("/admin/outreach/schedule", { preHandler: manage }, async (req, reply) => {
    const id = scheduleOf(req);
    await saveSchedule(scheduleSchema.parse(req.body), id);
    await wakeBlockedCampaigns();
    return reply.send({ success: true, data: await scheduleView(id) });
  });
  app.delete("/admin/outreach/schedule", { preHandler: manage }, async (req, reply) => {
    const id = scheduleOf(req);
    if (id) await removeSchedule(id);
    await wakeBlockedCampaigns();
    return reply.send({ success: true, data: await scheduleView(id) });
  });

  // Fila, falhas e teste
  app.get("/admin/outreach/queue", { preHandler: read }, async (req, reply) =>
    reply.send({ success: true, data: await getQueueView(await channelOf(req)) })
  );
  app.post(
    "/admin/outreach/recipients/:id/retry",
    { preHandler: [...manage, validateSchema(outreachIdParamsSchema, "params")] },
    async (req, reply) => {
      await retryRecipient((req.params as { id: string }).id);
      return reply.send({ success: true, data: null });
    }
  );
  app.post(
    "/admin/outreach/test",
    { preHandler: [...manage, validateSchema(testSendSchema, "body")] },
    async (req, reply) => {
      return reply.send({ success: true, data: await sendTest(testSendSchema.parse(req.body)) });
    }
  );

  // Envio direto e acompanhamento da entrega
  app.post(
    "/admin/outreach/send",
    { preHandler: [...manage, validateSchema(manualSendSchema, "body")] },
    async (req, reply) => reply.send({ success: true, data: await sendManual(manualSendSchema.parse(req.body)) })
  );
  app.get("/admin/outreach/delivery", { preHandler: read }, async (req, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(160) }).parse(req.query);
    const whatsapp = container.resolve<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider");
    const status = (await whatsapp.getDeliveryStatus?.(id, category(req))) ?? "PENDING";
    await saveManualStatus(id, status);
    return reply.send({ success: true, data: { status } });
  });

  app.get("/admin/outreach/send/history", { preHandler: read }, async (req, reply) =>
    reply.send({ success: true, data: await getManualHistory(await channelOf(req), limit(req)) })
  );
  app.get("/admin/outreach/numbers", { preHandler: read }, async (_req, reply) =>
    reply.send({ success: true, data: await getNumbersSummary() })
  );

  app.get("/admin/outreach/connection-log", { preHandler: read }, async (req, reply) =>
    reply.send({ success: true, data: await getConnectionLog(await channelOf(req), limit(req)) })
  );

  app.get("/admin/outreach/errors", { preHandler: read }, async (req, reply) =>
    reply.send({ success: true, data: await listErrors(limit(req)) })
  );

  app.get("/admin/outreach/health", { preHandler: read }, async (_req, reply) =>
    reply.send({ success: true, data: await listHealth() })
  );

  // Leads
  app.get(
    "/admin/outreach/leads",
    { preHandler: [...read, validateSchema(outreachListLeadsQuerySchema, "query")] },
    controller.listLeads.bind(controller)
  );
  app.post(
    "/admin/outreach/leads/import",
    { preHandler: [...manage, validateSchema(outreachImportLeadsBodySchema, "body")] },
    controller.importLeads.bind(controller)
  );
  app.post(
    "/admin/outreach/leads/:id/opt-out",
    { preHandler: [...manage, validateSchema(outreachIdParamsSchema, "params")] },
    controller.optOutLead.bind(controller)
  );

  // Campanhas
  app.get(
    "/admin/outreach/campaigns",
    { preHandler: [...read, validateSchema(outreachPaginationQuerySchema, "query")] },
    controller.listCampaigns.bind(controller)
  );
  app.post(
    "/admin/outreach/campaigns",
    { preHandler: [...manage, validateSchema(outreachCampaignBodySchema, "body")] },
    controller.createCampaign.bind(controller)
  );
  app.post(
    "/admin/outreach/campaigns/preview",
    { preHandler: [...read, validateSchema(outreachPreviewBodySchema, "body")] },
    controller.previewMessage.bind(controller)
  );
  app.get(
    "/admin/outreach/campaigns/:id",
    { preHandler: [...read, validateSchema(outreachIdParamsSchema, "params")] },
    controller.getCampaign.bind(controller)
  );
  app.get(
    "/admin/outreach/campaigns/:id/recipients",
    {
      preHandler: [
        ...read,
        validateSchema(outreachIdParamsSchema, "params"),
        validateSchema(outreachRecipientsQuerySchema, "query"),
      ],
    },
    controller.listRecipients.bind(controller)
  );
  app.delete(
    "/admin/outreach/campaigns/:id",
    { preHandler: [...manage, validateSchema(outreachIdParamsSchema, "params")] },
    async (req, reply) => {
      await deleteCampaign((req.params as { id: string }).id);
      return reply.send({ success: true, data: null });
    }
  );
  app.post(
    "/admin/outreach/campaigns/:id/start",
    {
      preHandler: [
        ...manage,
        validateSchema(outreachIdParamsSchema, "params"),
        validateSchema(outreachStartBodySchema, "body"),
      ],
    },
    controller.startCampaign.bind(controller)
  );
  app.post(
    "/admin/outreach/campaigns/:id/pause",
    {
      preHandler: [
        ...manage,
        validateSchema(outreachIdParamsSchema, "params"),
        validateSchema(outreachPauseBodySchema, "body"),
      ],
    },
    controller.pauseCampaign.bind(controller)
  );
  app.post(
    "/admin/outreach/campaigns/:id/resume",
    { preHandler: [...manage, validateSchema(outreachIdParamsSchema, "params")] },
    controller.resumeCampaign.bind(controller)
  );
  app.post(
    "/admin/outreach/campaigns/:id/cancel",
    { preHandler: [...manage, validateSchema(outreachIdParamsSchema, "params")] },
    controller.cancelCampaign.bind(controller)
  );
}
