import crypto from "node:crypto";
import { Readable } from "node:stream";
import type { FastifyReply, FastifyRequest } from "fastify";
import { getModuleLogger } from "@/shared/utils/logger";
import { InvoiceUseCases, type InvoiceWebhookRef } from "./invoiceUseCases";

/**
 * Webhook de status de NFS-e da Notaas — POST /api/webhooks/notaas.
 *
 * Segurança: HMAC-SHA256 do corpo bruto com `NOTAAS_WEBHOOK_SECRET`, no header
 * `X-Notaas-Signature`. O corpo só identifica QUAL nota mudou; o status vem de uma
 * consulta autenticada ao provedor (ver `InvoiceUseCases.syncFromWebhook`).
 */

const log = getModuleLogger("invoices:webhook");
const SIGNATURE_HEADER = "x-notaas-signature";

type RequestWithRawBody = FastifyRequest & { rawBody?: string };
type Json = Record<string, unknown>;

/** Guarda o corpo bruto (necessário para o HMAC) e devolve o stream ao parser JSON. */
export async function notaasWebhookPreParsing(
  request: FastifyRequest,
  _reply: FastifyReply,
  payload: NodeJS.ReadableStream
): Promise<NodeJS.ReadableStream> {
  const chunks: Buffer[] = [];
  for await (const chunk of payload) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks);
  (request as RequestWithRawBody).rawBody = raw.toString("utf8");
  return Readable.from(raw);
}

/** Segredos aceitos (vários separados por vírgula: um por projeto da Notaas). */
export function webhookSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.NOTAAS_WEBHOOK_SECRET ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Confere a assinatura. Tolerante ao formato do header: `<hex>`, `sha256=<hex>`, base64, ou
 * lista `t=<ts>,v1=<hex>` (nesse caso também tenta o HMAC de `<ts>.<corpo>`).
 */
export function verifyNotaasSignature(
  rawBody: string,
  header: string | undefined,
  secrets: string[]
): boolean {
  if (!header || secrets.length === 0) return false;

  const parts = header
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const timestamp = parts.find((p) => p.startsWith("t="))?.slice(2);
  const provided = parts
    .filter((p) => !p.startsWith("t="))
    .map((p) => p.replace(/^(sha256|v1)=/i, ""))
    .filter(Boolean);
  if (provided.length === 0) return false;

  for (const secret of secrets) {
    const signed = [rawBody, ...(timestamp ? [`${timestamp}.${rawBody}`] : [])];
    for (const message of signed) {
      const mac = crypto.createHmac("sha256", secret).update(message).digest();
      const hex = mac.toString("hex");
      const b64 = mac.toString("base64");
      if (provided.some((p) => safeEqual(p.toLowerCase(), hex) || safeEqual(p, b64))) return true;
    }
  }
  return false;
}

const asString = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;
const asObject = (v: unknown): Json | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;

/**
 * Extrai a referência da nota do payload sem depender de um formato único: o corpo pode vir
 * plano ou aninhado em `data`/`invoice`/`payload`. Um `id` solto na raiz é o id do evento,
 * por isso só vale dentro de um objeto aninhado.
 */
export function extractInvoiceRef(body: unknown): InvoiceWebhookRef {
  const root = asObject(body);
  if (!root) return {};
  const nested = ["data", "invoice", "payload"]
    .map((key) => asObject(root[key]))
    .filter((v): v is Json => v !== null);
  const inner = nested.map((n) => asObject(n.invoice)).filter((v): v is Json => v !== null);
  const scopes = [root, ...nested, ...inner];

  let externalId: string | null = null;
  let reference: string | null = null;
  for (const scope of scopes) {
    externalId ??= asString(scope.invoiceId) ?? asString(scope.invoice_id);
    reference ??= asString(scope.referencia) ?? asString(scope.reference);
  }
  if (!externalId) {
    for (const scope of [...nested, ...inner]) externalId ??= asString(scope.id);
  }
  return { externalId, reference };
}

function allowInsecureWebhooks(): boolean {
  return process.env.ALLOW_INSECURE_WEBHOOKS === "true";
}

export class InvoiceWebhookController {
  constructor(private readonly useCases = new InvoiceUseCases()) {}

  async handle(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const secrets = webhookSecrets();
    if (secrets.length === 0) {
      if (!allowInsecureWebhooks()) {
        request.log.error("NOTAAS_WEBHOOK_SECRET ausente — webhook da Notaas recusado.");
        return reply.status(503).send({ received: false, message: "Webhook não configurado" });
      }
      request.log.warn("ALLOW_INSECURE_WEBHOOKS=true — assinatura da Notaas não exigida (local).");
    } else {
      const raw = (request as RequestWithRawBody).rawBody ?? "";
      const header = request.headers[SIGNATURE_HEADER];
      const signature = Array.isArray(header) ? header[0] : header;
      if (!verifyNotaasSignature(raw, signature, secrets)) {
        return reply.status(401).send({ received: false, message: "Assinatura inválida" });
      }
    }

    const ref = extractInvoiceRef(request.body);
    if (!ref.externalId && !ref.reference) {
      // Evento sem nota identificável (ex.: teste do painel): confirmar evita reenvio infinito.
      return reply.status(200).send({ received: true, ignored: true });
    }

    try {
      const outcome = await this.useCases.syncFromWebhook(ref);
      log.info({ externalId: ref.externalId, outcome }, "Webhook da Notaas processado");
      return reply.status(200).send({ received: true, outcome });
    } catch (err) {
      // 5xx: a Notaas reenvia; o job de reconciliação também cobre a falha.
      request.log.error({ err }, "Erro ao sincronizar nota fiscal pelo webhook da Notaas");
      return reply.status(502).send({ received: false });
    }
  }
}
