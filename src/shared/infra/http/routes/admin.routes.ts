import { addExtraNumber, listExtraNumbers } from "@/shared/services/platformNumbers";
import { connectPlatformNumber, disconnectPlatformNumber, getPlatformNumberStatus, removePlatformNumber } from "@/shared/services/platformConnection";
import { FastifyInstance } from "fastify";
import { AdminDashboardController } from "@/modules/admin/controllers/AdminDashboardController";
import { AdminBarbershopController } from "@/modules/admin/controllers/AdminBarbershopController";
import { AdminUserController } from "@/modules/admin/controllers/AdminUserController";
import { AdminAuditLogController } from "@/modules/admin/controllers/AdminAuditLogController";
import { BlockedEntityAdminController } from "@/modules/admin/controllers/BlockedEntityController"
import { AdminNotificationController } from "@/modules/admin/controllers/AdminNotificationController";
import { AdminReferralsController } from "@/modules/admin/controllers/AdminReferralsController";
import { AdminOverviewController } from "@/modules/admin/controllers/AdminOverviewController";
import { AdminAccountsController } from "@/modules/admin/controllers/AdminAccountsController";
import { AdminAccountActionsController } from "@/modules/admin/controllers/AdminAccountActionsController";
import { AdminSegmentsController } from "@/modules/admin/controllers/AdminSegmentsController";
import { AdminCrmBackfillController } from "@/modules/admin/controllers/AdminCrmBackfillController";
import { AdminOperationsController } from "@/modules/admin/controllers/AdminOperationsController";
import { AdminWhatsAppController } from "@/modules/admin/controllers/AdminWhatsAppController";
import { AdminProductController } from "@/modules/admin/controllers/AdminProductController";
import { AdminEngagementController } from "@/modules/admin/controllers/AdminEngagementController";
import { AdminNpsController } from "@/modules/nps/controllers/AdminNpsController";
import { AdminSessionController } from "@/modules/admin/controllers/AdminSessionController";
import { TrafficReportController } from "@/modules/traffic/presentation/TrafficReportController";
import { trafficReportQuerySchema } from "@/modules/traffic/schemas/trafficSchemas";
import { authenticate } from "../middlewares/authenticate";
import { authorize } from "../middlewares/authorize";
import { setRlsContext } from "../middlewares/setRlsContext";
import { verifyInternalAdmin } from "../middlewares/verifyInternalAdmin";
import { requireInternalPermission } from "../middlewares/requireInternalPermission";
import { validateSchema } from "../middlewares/validateSchema";
import { adminAuditLogQuerySchema } from "@/modules/admin/schemas/internalSchemas";
import {
  npsCreateSurveysSchema,
  npsListQuerySchema,
  npsSummaryQuerySchema,
} from "@/modules/nps/npsSchemas";
import {
  adminAccountReasonSchema,
  adminAccountExtendTrialSchema,
  adminAccountChangePlanSchema,
} from "@/modules/admin/schemas/adminAccountsSchemas";
import {
  adminRevokeSessionSchema,
  adminRevokeUserSessionsSchema,
} from "@/modules/admin/schemas/adminSchemas";
import {
  adminBarbershopSegmentBodySchema,
  adminBarbershopSegmentParamsSchema,
} from "@/modules/admin/schemas/adminSegmentsSchemas";
import { adminCrmBackfillRunsQuerySchema } from "@/modules/admin/schemas/adminCrmBackfillSchemas";
import { INTERNAL_PERMISSIONS } from "@/modules/admin/internalPermissions";
import {
  whatsappBatchAiSchema,
  whatsappBatchOwnerBotSchema,
  whatsappInstanceReasonSchema,
  whatsappPaginationQuerySchema,
  whatsappQueueParamsSchema,
  whatsappPatchShopAiSchema,
  whatsappPatchShopOwnerBotSchema,
  whatsappPlatformSettingsPutSchema,
  whatsappReasonSchema,
} from "@/modules/admin/schemas/adminWhatsAppSchemas";
import { getNotificationOperationsHealth } from "@/modules/notifications/services/notificationOperationsService";

const dashboardController = new AdminDashboardController();
const barbershopController = new AdminBarbershopController();
const userController = new AdminUserController();
const auditLogController = new AdminAuditLogController();
const blockedEntityController = new BlockedEntityAdminController();
const notificationController = new AdminNotificationController();
const referralsController = new AdminReferralsController();
const overviewController = new AdminOverviewController();
const accountsController = new AdminAccountsController();
const accountActionsController = new AdminAccountActionsController();
const segmentsController = new AdminSegmentsController();
const crmBackfillController = new AdminCrmBackfillController();
const operationsController = new AdminOperationsController();
const whatsappController = new AdminWhatsAppController();
const productController = new AdminProductController();
const engagementController = new AdminEngagementController();
const npsController = new AdminNpsController();
const sessionController = new AdminSessionController();
const trafficController = new TrafficReportController();

export async function adminRoutes(app: FastifyInstance) {
  const preHandler = [authenticate, authorize(["MASTER_ADMIN"]), verifyInternalAdmin, setRlsContext];
  const dashboardRead = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.DASHBOARD_READ)];
  const barbershopsManage = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.BARBERSHOPS_MANAGE)];
  const usersManage = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.USERS_MANAGE)];
  const auditRead = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.AUDIT_READ)];
  const operationsRead = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.OPERATIONS_READ)];
  const whatsappRead = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.WHATSAPP_READ)];
  const whatsappManage = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.WHATSAPP_MANAGE)];
  const referralsRead = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.REFERRALS_READ)];
  const accountsManage = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.ACCOUNTS_MANAGE)];
  const accountsImpersonate = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.ACCOUNTS_IMPERSONATE)];
  const trafficRead = [...preHandler, requireInternalPermission(INTERNAL_PERMISSIONS.TRAFFIC_READ)];

  // ─── Dashboard ───────────────────────────────────────────────────────────
  app.get("/admin/dashboard", { preHandler: dashboardRead }, dashboardController.getDashboard.bind(dashboardController));
  app.get("/admin/overview", { preHandler: dashboardRead }, overviewController.getOverview.bind(overviewController));
  app.get("/admin/product/adoption", { preHandler: dashboardRead }, productController.adoption.bind(productController));
  app.get("/admin/engagement/summary", { preHandler: dashboardRead }, engagementController.summary.bind(engagementController));

  // ─── NPS (pesquisas reais) ──────────────────────────────────────────────
  app.post("/admin/nps/surveys", {
    preHandler: [...barbershopsManage, validateSchema(npsCreateSurveysSchema, "body")],
  }, npsController.createSurveys.bind(npsController));
  app.get("/admin/nps/summary", {
    preHandler: [...dashboardRead, validateSchema(npsSummaryQuerySchema, "query")],
  }, npsController.summary.bind(npsController));
  app.get("/admin/nps/surveys", {
    preHandler: [...dashboardRead, validateSchema(npsListQuerySchema, "query")],
  }, npsController.list.bind(npsController));

  // ─── Barbearias ──────────────────────────────────────────────────────────
  app.get("/admin/barbershops", { preHandler: barbershopsManage }, barbershopController.list.bind(barbershopController));
  app.post("/admin/barbershops", { preHandler: barbershopsManage }, barbershopController.create.bind(barbershopController));
  app.patch("/admin/barbershops/:id/status", { preHandler: barbershopsManage }, barbershopController.updateStatus.bind(barbershopController));

  // ─── Segmentos (catálogo versionado em código; troca com motivo + auditoria) ──
  app.get("/admin/segments", { preHandler: dashboardRead }, segmentsController.list.bind(segmentsController));
  app.patch("/admin/barbershops/:id/segment", {
    preHandler: [
      ...accountsManage,
      validateSchema(adminBarbershopSegmentParamsSchema, "params"),
      validateSchema(adminBarbershopSegmentBodySchema, "body"),
    ],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, segmentsController.updateSegment.bind(segmentsController));
  app.post("/admin/barbershops/:id/resend-invite", {
    preHandler: barbershopsManage,
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, barbershopController.resendInvite.bind(barbershopController));

  // ─── Contas ───────────────────────────────────────────────────────────────
  app.get("/admin/accounts", { preHandler: barbershopsManage }, accountsController.list.bind(accountsController));
  app.get("/admin/accounts/:id", { preHandler: barbershopsManage }, accountsController.getAccount.bind(accountsController));

  // ─── Contas: ações de controle (todas com motivo ≥10 + auditoria) ────────
  const accountActionRate = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };
  const reasonAction = [...accountsManage, validateSchema(adminAccountReasonSchema, "body")];

  app.post("/admin/accounts/:id/suspend", { preHandler: reasonAction, ...accountActionRate }, accountActionsController.suspend.bind(accountActionsController));
  app.post("/admin/accounts/:id/reactivate", { preHandler: reasonAction, ...accountActionRate }, accountActionsController.reactivate.bind(accountActionsController));
  app.post("/admin/accounts/:id/approve", { preHandler: reasonAction, ...accountActionRate }, accountActionsController.approve.bind(accountActionsController));
  app.post("/admin/accounts/:id/reject", { preHandler: reasonAction, ...accountActionRate }, accountActionsController.reject.bind(accountActionsController));
  app.post("/admin/accounts/:id/block", { preHandler: reasonAction, ...accountActionRate }, accountActionsController.block.bind(accountActionsController));
  app.post("/admin/accounts/:id/notify", { preHandler: reasonAction, ...accountActionRate }, accountActionsController.notifyOwner.bind(accountActionsController));
  app.post("/admin/accounts/:id/extend-trial", {
    preHandler: [...accountsManage, validateSchema(adminAccountExtendTrialSchema, "body")],
    ...accountActionRate,
  }, accountActionsController.extendTrial.bind(accountActionsController));
  app.post("/admin/accounts/:id/change-plan", {
    preHandler: [...accountsManage, validateSchema(adminAccountChangePlanSchema, "body")],
    ...accountActionRate,
  }, accountActionsController.changePlan.bind(accountActionsController));
  app.post("/admin/accounts/:id/grant-plan", {
    preHandler: [...accountsManage, validateSchema(adminAccountChangePlanSchema, "body")],
    ...accountActionRate,
  }, accountActionsController.grantPlan.bind(accountActionsController));
  app.post("/admin/accounts/:id/revoke-plan", {
    preHandler: reasonAction,
    ...accountActionRate,
  }, accountActionsController.revokePlan.bind(accountActionsController));
  app.post("/admin/accounts/:id/impersonate", {
    preHandler: [...accountsImpersonate, validateSchema(adminAccountReasonSchema, "body")],
    config: { rateLimit: { max: 5, timeWindow: "5 minutes" } },
  }, accountActionsController.impersonate.bind(accountActionsController));

  // ─── Usuários ────────────────────────────────────────────────────────────
  app.get("/admin/users", { preHandler: usersManage }, userController.list.bind(userController));
  app.post("/admin/users", { preHandler: usersManage }, userController.create.bind(userController));
  app.patch("/admin/users/:id", { preHandler: usersManage }, userController.update.bind(userController));
  app.delete("/admin/users/:id", { preHandler: usersManage }, userController.delete.bind(userController));

  // ─── Sessões (dispositivos) ───────────────────────────────────────────────
  app.get("/admin/sessions", { preHandler: usersManage }, sessionController.list.bind(sessionController));
  app.post("/admin/sessions/:id/revoke", {
    preHandler: [...usersManage, validateSchema(adminRevokeSessionSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, sessionController.revoke.bind(sessionController));
  app.post("/admin/users/:id/revoke-all-sessions", {
    preHandler: [...usersManage, validateSchema(adminRevokeUserSessionsSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, sessionController.revokeAllForUser.bind(sessionController));

  // ─── Auditoria ───────────────────────────────────────────────────────────
  app.get("/admin/audit-logs", {
    preHandler: [...auditRead, validateSchema(adminAuditLogQuerySchema, "query")],
  }, auditLogController.list.bind(auditLogController));
  app.get("/admin/audit-logs/facets", { preHandler: auditRead }, auditLogController.facets.bind(auditLogController));
  app.get("/admin/audit-logs/alerts", { preHandler: auditRead }, auditLogController.alerts.bind(auditLogController));
  // Sessões agora têm endpoint próprio (/admin/sessions) com dados reais de UserSession.
  app.get("/admin/audit-logs/export", {
    preHandler: [...auditRead, validateSchema(adminAuditLogQuerySchema, "query")],
  }, auditLogController.export.bind(auditLogController));

  // ─── Tráfego do site (beacon anônimo) ─────────────────────────────────────
  app.get("/admin/traffic", {
    preHandler: [...trafficRead, validateSchema(trafficReportQuerySchema, "query")],
  }, trafficController.report.bind(trafficController));
  app.get("/admin/traffic/export", {
    preHandler: [...trafficRead, validateSchema(trafficReportQuerySchema, "query")],
  }, trafficController.export.bind(trafficController));

  // ─── Entidades Bloqueadas ─────────────────────────────────────────────────
  app.get("/admin/blocked-entities", { preHandler: operationsRead }, blockedEntityController.list.bind(blockedEntityController));
  app.get("/admin/blocked-entities/:id", { preHandler: operationsRead }, blockedEntityController.get.bind(blockedEntityController));
  app.post("/admin/blocked-entities", { preHandler: operationsRead }, blockedEntityController.block.bind(blockedEntityController));
  app.delete("/admin/blocked-entities/:id", { preHandler: operationsRead }, blockedEntityController.unblock.bind(blockedEntityController));

  // ─── Operação ─────────────────────────────────────────────────────────────
  app.get("/admin/operations/health", { preHandler: operationsRead }, operationsController.health.bind(operationsController));

  // ─── Notificações ─────────────────────────────────────────────────────────
  app.get("/admin/notifications", { preHandler: operationsRead }, notificationController.list.bind(notificationController));
  app.get("/admin/notifications/unread-count", { preHandler: operationsRead }, notificationController.unreadCount.bind(notificationController));
  app.patch("/admin/notifications/read-all", { preHandler: operationsRead }, notificationController.markAllRead.bind(notificationController));
  app.patch("/admin/notifications/:id/read", { preHandler: operationsRead }, notificationController.markRead.bind(notificationController));
  app.get("/admin/operations/notifications", { preHandler: operationsRead }, async (_request, reply) => {
    return reply.send({ success: true, data: await getNotificationOperationsHealth() });
  });

  // ─── WhatsApp (controle) ───────────────────────────────────────────────
  app.get("/admin/whatsapp/overview", { preHandler: whatsappRead }, whatsappController.overview.bind(whatsappController));
  app.get("/admin/whatsapp/platform/status", { preHandler: whatsappRead }, async (request, reply) =>
    reply.send({ success: true, data: await getPlatformNumberStatus((request.query as { instance?: string }).instance) }));
  app.get("/admin/whatsapp/platform/numbers", { preHandler: whatsappRead }, async (_request, reply) =>
    reply.send({ success: true, data: await listExtraNumbers() }));
  app.post("/admin/whatsapp/platform/numbers", { preHandler: whatsappManage }, async (_request, reply) =>
    reply.send({ success: true, data: await addExtraNumber() }));
  app.post("/admin/whatsapp/platform/remove", { preHandler: whatsappManage }, async (request, reply) =>
    reply.send({ success: true, data: await removePlatformNumber((request.body as { instance: string }).instance) }));
  app.post("/admin/whatsapp/platform/connect", {
    preHandler: whatsappManage,
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
  }, async (_request, reply) => reply.send({ success: true, data: await connectPlatformNumber((_request.body as { phoneNumber?: string } | null)?.phoneNumber, (_request.body as { instance?: string } | null)?.instance) }));
  app.post("/admin/whatsapp/platform/disconnect", {
    preHandler: whatsappManage,
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
  }, async (_request, reply) => reply.send({ success: true, data: await disconnectPlatformNumber((_request.body as { instance?: string } | null)?.instance) }));
  app.get("/admin/whatsapp/instances", {
    preHandler: [...whatsappRead, validateSchema(whatsappPaginationQuerySchema, "query")],
  }, whatsappController.instances.bind(whatsappController));
  app.get("/admin/whatsapp/platform-settings", { preHandler: whatsappRead }, whatsappController.platformSettingsGet.bind(whatsappController));
  app.put("/admin/whatsapp/platform-settings", {
    preHandler: [...whatsappManage, validateSchema(whatsappPlatformSettingsPutSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.platformSettingsPut.bind(whatsappController));
  app.get("/admin/whatsapp/shops", { preHandler: whatsappRead }, whatsappController.shops.bind(whatsappController));
  app.post("/admin/whatsapp/shops/batch/ai", {
    preHandler: [...whatsappManage, validateSchema(whatsappBatchAiSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.batchPatchShopAi.bind(whatsappController));
  app.post("/admin/whatsapp/shops/batch/owner-bot", {
    preHandler: [...whatsappManage, validateSchema(whatsappBatchOwnerBotSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.batchPatchShopOwnerBot.bind(whatsappController));
  app.patch("/admin/whatsapp/shops/:id/ai", {
    preHandler: [...whatsappManage, validateSchema(whatsappPatchShopAiSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.patchShopAi.bind(whatsappController));
  app.patch("/admin/whatsapp/shops/:id/owner-bot", {
    preHandler: [...whatsappManage, validateSchema(whatsappPatchShopOwnerBotSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.patchShopOwnerBot.bind(whatsappController));
  app.post("/admin/whatsapp/shops/:id/instance/reconnect", {
    preHandler: [...whatsappManage, validateSchema(whatsappInstanceReasonSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.shopInstanceReconnect.bind(whatsappController));
  app.post("/admin/whatsapp/shops/:id/instance/logout", {
    preHandler: [...whatsappManage, validateSchema(whatsappInstanceReasonSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.shopInstanceLogout.bind(whatsappController));
  app.get("/admin/whatsapp/ai/conversations", { preHandler: whatsappRead }, whatsappController.aiConversations.bind(whatsappController));
  app.get("/admin/whatsapp/ai/conversations/:id", { preHandler: whatsappRead }, whatsappController.aiConversationDetail.bind(whatsappController));
  app.post("/admin/whatsapp/ai/conversations/:id/transfer", {
    preHandler: [...whatsappManage, validateSchema(whatsappReasonSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.aiTransfer.bind(whatsappController));
  app.get("/admin/whatsapp/owner-bot/action-logs", { preHandler: whatsappRead }, whatsappController.ownerBotActionLogs.bind(whatsappController));
  app.get("/admin/whatsapp/notifications/failed", { preHandler: whatsappRead }, whatsappController.failedNotifications.bind(whatsappController));
  app.post("/admin/whatsapp/notifications/:id/retry", {
    preHandler: [...whatsappManage, validateSchema(whatsappReasonSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.retryDelivery.bind(whatsappController));
  app.post("/admin/whatsapp/outbox/:id/retry", {
    preHandler: [...whatsappManage, validateSchema(whatsappReasonSchema, "body")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.retryOutbox.bind(whatsappController));
  app.get("/admin/whatsapp/queues", { preHandler: whatsappRead }, whatsappController.queues.bind(whatsappController));
  app.post("/admin/whatsapp/queues/:queue/:jobId/reprocess", {
    preHandler: [...whatsappManage, validateSchema(whatsappReasonSchema, "body"), validateSchema(whatsappQueueParamsSchema, "params")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.reprocessJob.bind(whatsappController));
  app.post("/admin/whatsapp/queues/:queue/:jobId/clean", {
    preHandler: [...whatsappManage, validateSchema(whatsappReasonSchema, "body"), validateSchema(whatsappQueueParamsSchema, "params")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, whatsappController.cleanJob.bind(whatsappController));

  // ─── CRM: histórico de execuções do backfill ──────────────────────────────
  app.get("/admin/crm/backfill/runs", {
    preHandler: [...dashboardRead, validateSchema(adminCrmBackfillRunsQuerySchema, "query")],
  }, crmBackfillController.runs.bind(crmBackfillController));

  // ─── Indicações ───────────────────────────────────────────────────────────
  app.get("/admin/referrals", { preHandler: referralsRead }, referralsController.getStats.bind(referralsController));
}
