import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "@/shared/errors/AppError";
import { resolveBarbershopId } from "@/shared/utils/barbershopScope";
import { InvoiceUseCases } from "./invoiceUseCases";
import {
  cancelInvoiceSchema,
  fiscalSettingsSchema,
  issueInvoiceSchema,
  listInvoicesQuerySchema,
} from "./invoiceSchema";

function shopId(request: FastifyRequest): string {
  const query = request.query as { barbershopId?: string } | undefined;
  return resolveBarbershopId(request.user!, query?.barbershopId);
}

export class InvoiceController {
  private useCases = new InvoiceUseCases();

  async list(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const query = listInvoicesQuerySchema.parse(request.query);
    const { records, total } = await this.useCases.list(shopId(request), query);
    reply.send({
      success: true,
      data: records,
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.max(1, Math.ceil(total / query.limit)),
    });
  }

  async get(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    reply.send({ success: true, data: await this.useCases.get(shopId(request), id) });
  }

  async issue(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const body = issueInvoiceSchema.parse(request.body);
    reply.status(201).send({ success: true, data: await this.useCases.issue(shopId(request), body) });
  }

  async resend(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    reply.send({ success: true, data: await this.useCases.resend(shopId(request), id) });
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
    const xml = await this.useCases.getXml(shopId(request), id);
    reply
      .header("Content-Type", "application/xml; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="nfse-${id}.xml"`)
      .send(xml);
  }

  async getSettings(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    reply.send({ success: true, data: await this.useCases.getSettings(shopId(request)) });
  }

  async updateSettings(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const body = fiscalSettingsSchema.parse(request.body);
    reply.send({ success: true, data: await this.useCases.updateSettings(shopId(request), body) });
  }

  async uploadCertificate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    let file: { filename: string; buffer: Buffer } | null = null;
    let password = "";
    // `parts()` e não `file()`: os campos de texto podem chegar antes ou depois do arquivo.
    for await (const part of request.parts()) {
      if (part.type === "file") {
        file = { filename: part.filename, buffer: await part.toBuffer() };
      } else if (part.fieldname === "password") {
        password = String(part.value ?? "");
      }
    }
    if (!file) throw new AppError("Envie o arquivo do certificado (.pfx ou .p12).", 400);
    reply.send({ success: true, data: await this.useCases.uploadCertificate(shopId(request), file, password) });
  }
}
