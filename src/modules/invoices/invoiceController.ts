import { createAuditLog } from "@/shared/services/auditLogService";
import { z } from "zod";
import { health, provision } from "./fiscalAdmin";
import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "@/shared/errors/AppError";
import { resolveBarbershopId } from "@/shared/utils/barbershopScope";
import { InvoiceUseCases } from "./invoiceUseCases";
import {
  cancelInvoiceSchema,
  fiscalSettingsSchema,
  issueInvoiceSchema,
  invoiceXmlQuerySchema,
  listInvoicesQuerySchema,
  resendEmailSchema,
  resendWhatsAppSchema,
} from "./invoiceSchema";

function shopId(request: FastifyRequest): string {
  const query = request.query as { barbershopId?: string } | undefined;
  return resolveBarbershopId(request.user!, query?.barbershopId);
}

async function audit(request: FastifyRequest, action: string, details?: object) {
  await createAuditLog({
    userId: request.user!.id,
    action,
    resource: "tax_invoice_settings",
    barbershopId: shopId(request),
    details: details ? JSON.stringify(details) : undefined,
  });
}
export class InvoiceController {
  private useCases = new InvoiceUseCases();

  async accounting(request: FastifyRequest, reply: FastifyReply) {
    const { month } = z
      .object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) })
      .parse(request.query);
    const { accountingZip, accountingZipFileName } = await import("./accounting");
    const stream = await accountingZip(shopId(request), month, this.useCases);
    return reply
      .type("application/zip")
      .header("Cache-Control", "no-store")
      .header("Content-Disposition", 'attachment; filename="' + accountingZipFileName(month) + '"')
      .send(stream);
  }
  async healthAdmin(request: FastifyRequest) {
    const { cursor } = z.object({ cursor: z.string().uuid().optional() }).parse(request.query);
    return { success: true, data: await health(cursor) };
  }
  async provision(request: FastifyRequest) {
    const data = await provision(z.string().uuid().parse(shopId(request)), request.body);
    await audit(request, "FISCAL_PROJECT_BOUND", data);
    return { success: true, data };
  }

  async list(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const query = listInvoicesQuerySchema.parse(request.query);
    reply.send({ success: true, data: await this.useCases.list(shopId(request), query) });
  }

  async get(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    reply.send({ success: true, data: await this.useCases.get(shopId(request), id) });
  }

  async issue(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const body = issueInvoiceSchema.parse(request.body);
    const key = request.headers["idempotency-key"];
    if (typeof key !== "string" || !key.trim() || key.length > 100)
      throw new AppError("Informe Idempotency-Key com até 100 caracteres.", 400);
    const data = await this.useCases.issue(
      shopId(request),
      body,
      Array.isArray(key) ? key[0] : key
    );
    reply.status(201).send({ success: true, data });
  }

  async reissue(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    reply.send({ success: true, data: await this.useCases.reissue(shopId(request), id) });
  }

  /** POST /invoices/:id/resend/email — corpo opcional `{ to }` (sem ele, o e-mail do cliente). */
  async resendEmail(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const body = resendEmailSchema.parse(request.body ?? {});
    const data = await this.useCases.resend(shopId(request), id, "EMAIL", body.to);
    reply.send({ success: true, data });
  }

  /** POST /invoices/:id/resend/whatsapp — corpo opcional `{ to }` (sem ele, o telefone do cliente). */
  async resendWhatsApp(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const body = resendWhatsAppSchema.parse(request.body ?? {});
    const data = await this.useCases.resend(shopId(request), id, "WHATSAPP", body.to);
    reply.send({ success: true, data });
  }

  async cancel(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const { reason } = cancelInvoiceSchema.parse(request.body);
    reply.send({ success: true, data: await this.useCases.cancel(shopId(request), id, reason) });
  }

  async pdf(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const result = await this.useCases.getPdf(shopId(request), id);
    if (result.redirectUrl) {
      reply.redirect(result.redirectUrl);
      return;
    }
    reply
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `inline; filename="nfse-${id}.pdf"`)
      .send(result.buffer);
  }

  async xml(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const { type } = invoiceXmlQuerySchema.parse(request.query ?? {});
    const xml = await this.useCases.getXml(shopId(request), id, type);
    reply
      .header("Content-Type", "application/xml; charset=utf-8")
      .header(
        "Content-Disposition",
        `attachment; filename="nfse-${id}${type === "cancel" ? "-cancelamento" : ""}.xml"`
      )
      .send(xml);
  }

  async getSettings(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    reply.send({ success: true, data: await this.useCases.getSettings(shopId(request)) });
  }

  async updateSettings(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const body = fiscalSettingsSchema.parse(request.body);
    const data = await this.useCases.updateSettings(shopId(request), body);
    await audit(request, "FISCAL_SETTINGS_UPDATED", {
      enabled: data.enabled,
      provider: data.provider,
      environment: data.environment,
      autoIssue: data.autoIssue,
      autoEmail: data.autoEmail,
      autoWhatsapp: data.autoWhatsapp,
      issRate: data.issRate,
      serviceCode: data.serviceCode,
      municipalServiceCode: data.municipalServiceCode,
    });
    reply.send({ success: true, data });
  }

  async testConnection(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    reply.send({ success: true, data: await this.useCases.testConnection(shopId(request)) });
  }

  async uploadCertificate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    let file: { filename: string; buffer: Buffer } | null = null;
    let password = "";
    // `parts()` e não `file()`: os campos de texto podem chegar antes ou depois do arquivo.
    for await (const part of request.parts({
      limits: { files: 1, fields: 1, fileSize: 512 * 1024 },
    })) {
      if (part.type === "file") {
        file = { filename: part.filename, buffer: await part.toBuffer() };
      } else if (part.fieldname === "password") {
        password = String(part.value ?? "");
      }
    }
    if (!file) throw new AppError("Envie o arquivo do certificado (.pfx ou .p12).", 400);
    const data = await this.useCases.uploadCertificate(shopId(request), file, password);
    await audit(request, "FISCAL_CERTIFICATE_UPLOADED");
    reply.send({ success: true, data });
  }
}
