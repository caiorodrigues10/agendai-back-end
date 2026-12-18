import { verifyInternalAdmin } from "@/shared/infra/http/middlewares/verifyInternalAdmin";
import { requireInternalPermission } from "@/shared/infra/http/middlewares/requireInternalPermission";
import { INTERNAL_PERMISSIONS } from "@/modules/admin/internalPermissions";
import type { FastifyInstance } from "fastify";
import { verifyFiscalAdmin } from "@/shared/infra/http/middlewares/verifyFiscalAdmin";
import { authenticate } from "@/shared/infra/http/middlewares/authenticate";
import { authorize } from "@/shared/infra/http/middlewares/authorize";
import { checkSubscription } from "@/shared/infra/http/middlewares/checkSubscription";
import { checkDashboardAccess } from "@/shared/infra/http/middlewares/checkDashboardAccess";
import { setRlsContext } from "@/shared/infra/http/middlewares/setRlsContext";
import { InvoiceController } from "./invoiceController";
import { InvoiceWebhookController, notaasWebhookPreParsing } from "./invoiceWebhook";

export async function invoiceRoutes(app: FastifyInstance) {
  const c = new InvoiceController();
  const webhook = new InvoiceWebhookController();
  const ownerGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER"]),
    verifyFiscalAdmin,
    checkSubscription,
    checkDashboardAccess,
    setRlsContext,
  ];

  // Webhook de status da Notaas — sem usuário logado, autenticado por HMAC (X-Notaas-Signature).
  app.post(
    "/webhooks/notaas",
    {
      config: { rateLimit: { max: 100, timeWindow: "1 minute" } },
      preParsing: notaasWebhookPreParsing,
    },
    webhook.handle.bind(webhook)
  );

  const admin = [
    authenticate,
    authorize(["MASTER_ADMIN"]),
    verifyInternalAdmin,
    setRlsContext,
    requireInternalPermission(INTERNAL_PERMISSIONS.FINANCE_READ),
  ];
  app.get("/invoices/health-admin", { preHandler: admin }, c.healthAdmin.bind(c));
  app.post(
    "/invoices/provision",
    { preHandler: [...admin, requireInternalPermission(INTERNAL_PERMISSIONS.ALL)] },
    c.provision.bind(c)
  );
  app.get(
    "/invoices/accounting",
    { preHandler: ownerGuard, config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    c.accounting.bind(c)
  );
  // Configuração fiscal (rotas estáticas antes das com :id)
  app.get("/invoices/fiscal-settings", { preHandler: ownerGuard }, c.getSettings.bind(c));
  app.put("/invoices/fiscal-settings", { preHandler: ownerGuard }, c.updateSettings.bind(c));
  app.post(
    "/invoices/fiscal-settings/test-connection",
    { preHandler: ownerGuard },
    c.testConnection.bind(c)
  );
  app.post(
    "/invoices/fiscal-settings/certificate",
    { preHandler: ownerGuard },
    c.uploadCertificate.bind(c)
  );

  app.get("/invoices", { preHandler: ownerGuard }, c.list.bind(c));
  app.post("/invoices", { preHandler: ownerGuard }, c.issue.bind(c));
  app.get("/invoices/:id", { preHandler: ownerGuard }, c.get.bind(c));
  app.post("/invoices/:id/cancel", { preHandler: ownerGuard }, c.cancel.bind(c));
  app.post("/invoices/:id/reissue", { preHandler: ownerGuard }, c.reissue.bind(c));
  app.post("/invoices/:id/resend/email", { preHandler: ownerGuard }, c.resendEmail.bind(c));
  app.post("/invoices/:id/resend/whatsapp", { preHandler: ownerGuard }, c.resendWhatsApp.bind(c));
  app.get("/invoices/:id/pdf", { preHandler: ownerGuard }, c.pdf.bind(c));
  app.get("/invoices/:id/xml", { preHandler: ownerGuard }, c.xml.bind(c));
}
