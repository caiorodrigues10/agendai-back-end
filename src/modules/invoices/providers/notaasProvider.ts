import { AppError } from "@/shared/errors/AppError";
import type {
  InvoiceProvider,
  ProviderCancelResult,
  ProviderInvoiceInput,
  ProviderInvoiceRef,
  ProviderIssueResult,
  ProviderSettings,
  ProviderStatusResult,
} from "./types";

/**
 * Adaptador da Notaas (NFS-e). Contrato conforme https://docs.notaas.com.br/docs/endpoints
 *
 * - Base: https://platform.notaas.com.br/api/v1 (sobrescrevível por NOTAAS_API_URL).
 * - Autenticação: header `x-api-key` com a chave de PROJETO (`ntaas_...`) do estabelecimento.
 * - Emissão é assíncrona: POST /emitir responde 202 (`queued`) e o andamento sai em
 *   GET /invoices/{id}/status (`queued` → `processing` → `issued` | `error`).
 * - Cancelamento também é assíncrono: POST /cancelar responde 202 e a decisão do município
 *   aparece em `cancelOutcome` / status `cancelled`.
 * - `Idempotency-Key` evita nota duplicada em retry (mesma chave + mesmo corpo = mesma nota).
 */
const DEFAULT_BASE_URL = "https://platform.notaas.com.br/api/v1";
const REQUEST_TIMEOUT_MS = 15_000;
const DOCUMENT_TIMEOUT_MS = 30_000;
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const MAX_ERROR_LENGTH = 900;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type Json = Record<string, unknown>;

const onlyDigits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");
const round2 = (n: number) => Math.round(n * 100) / 100;
const asString = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** Item da LC 116 → código aceito pela Notaas (4 a 6 dígitos; ela normaliza para 6). */
export function toServiceCode(serviceCode: string | null | undefined): string | undefined {
  const digits = onlyDigits(serviceCode);
  return digits.length >= 4 && digits.length <= 6 ? digits : undefined;
}

/** Corpo do POST /emitir. Sem documento do tomador a nota sai para consumidor final. */
export function buildEmissionBody(settings: ProviderSettings, invoice: ProviderInvoiceInput): Json {
  const doc = (invoice.recipientDoc || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const codigo = toServiceCode(settings.serviceCode);
  const body: Json = {
    referencia: invoice.id,
    ...(invoice.competence ? { competencia: invoice.competence } : {}),
    servico: {
      descricao: invoice.description,
      ...(codigo ? { codigo } : {}),
      ...(settings.municipalServiceCode
        ? { codigoTributacaoMunicipal: settings.municipalServiceCode }
        : {}),
    },
    valores: { total: round2(invoice.serviceValue), aliquotaIss: settings.issRate },
  };
  // A Notaas devolve 400 para tomador parcial: ou vai completo (documento + nome) ou não vai.
  if (doc.length === 11 || doc.length === 14) {
    body.tomador = {
      [doc.length === 11 ? "cpf" : "cnpj"]: doc,
      nome: invoice.recipientName,
      ...(invoice.recipientEmail ? { email: invoice.recipientEmail } : {}),
    };
  }
  return body;
}

/**
 * Número curto da NFS-e nacional: só da chave de acesso (`chNFSe`, 50 posições — número em
 * 23–35, doc `/endpoints`). Sem chave válida devolve `null`: `numeroNfe`/`codigoVerificacaoSp`
 * NUNCA são usados como número (idDps tem "NFS"+50 = 53 caracteres; truncar cortaria dado).
 */
export function pickNumber(data: Json): string | null {
  const chave = asString(data.chNFSe);
  if (!chave || chave.length !== 50) return null;
  const curto = chave.substring(23, 36);
  return /^\d{13}$/.test(curto) ? curto.replace(/^0+(?=\d)/, "") : null;
}

function rejectionMessage(data: Json): string | null {
  const list = Array.isArray(data.rejection_errors)
    ? data.rejection_errors
    : Array.isArray(data.errors)
      ? data.errors
      : [];
  const details = list
    .map((e) => {
      const item = (e ?? {}) as Json;
      return [asString(item.Codigo), asString(item.Descricao), asString(item.Complemento)]
        .filter(Boolean)
        .join(" - ");
    })
    .filter(Boolean);
  const base = asString(data.msg_rejeicao) ?? asString(data.errorMessage);
  const code = asString(data.cod_rejeicao) ?? asString(data.errorCode);
  const text = [base, ...details].filter(Boolean).join(" | ");
  if (!text) return code ? `Rejeitada pelo município (${code}).` : null;
  return (code && !text.includes(code) ? `[${code}] ${text}` : text).slice(0, MAX_ERROR_LENGTH);
}

export class NotaasInvoiceProvider implements InvoiceProvider {
  readonly kind = "NOTAAS" as const;
  private readonly baseUrl: string;

  constructor(
    private readonly fetchImpl: FetchLike = (input, init) => globalThis.fetch(input, init),
    baseUrl: string = process.env.NOTAAS_API_URL || DEFAULT_BASE_URL
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async issue(
    settings: ProviderSettings,
    invoice: ProviderInvoiceInput
  ): Promise<ProviderIssueResult> {
    const res = await this.call(settings, "POST", "/emitir", {
      body: buildEmissionBody(settings, invoice),
      headers: { "Idempotency-Key": `agendai-${invoice.id}-${invoice.attempt}` },
    });
    // Dados recusados: não adianta tentar de novo sem corrigir (cadastro, documento, valores).
    if (res.status === 400) {
      return { status: "REJECTED", errorMessage: (await this.httpError(res)).message };
    }
    // Conflito de Idempotency-Key (mesma chave + payload diferente — doc /endpoints): a nova
    // tentativa (reemitir) usa chave nova e resolve; aqui só avisamos o que aconteceu.
    if (res.status === 409) {
      return {
        status: "REJECTED",
        errorMessage:
          "A Notaas recusou: esta nota já foi enviada com a mesma chave de idempotência e um conteúdo diferente. Reenvie para gerar uma nova tentativa.",
      };
    }
    if (!res.ok) throw await this.httpError(res);

    const data = await this.json(res);
    const externalId = asString(data.invoiceId);
    if (!externalId)
      throw new AppError("Resposta inesperada da Notaas: nota sem identificador.", 502);
    return { status: "PROCESSING", externalId };
  }

  async getStatus(
    settings: ProviderSettings,
    invoice: { externalId: string }
  ): Promise<ProviderStatusResult> {
    const res = await this.call(
      settings,
      "GET",
      `/invoices/${encodeURIComponent(invoice.externalId)}/status`
    );
    if (!res.ok) throw await this.httpError(res);
    const data = await this.json(res);

    const status = String(data.status ?? "").toLowerCase();
    const outcome = asString(data.cancelOutcome);
    const ambiente = asString(data.ambiente)?.toLowerCase();

    if (status === "error") {
      return {
        status: "REJECTED",
        errorMessage: rejectionMessage(data) ?? "A Notaas não conseguiu emitir a nota.",
      };
    }
    if (status === "cancelled") {
      return {
        status: "CANCELED",
        number: pickNumber(data),
        protocol: asString(data.chNFSe),
        canceledAt: data.cancelledAt ? new Date(String(data.cancelledAt)) : null,
      };
    }

    if (status === "issued" || status === "cancelling" || status === "validated") {
      // Nota de homologação não tem valor fiscal: com produção configurada, jamais pode virar "emitida".
      if (settings.environment === "PRODUCTION" && ambiente === "homologacao") {
        return {
          status: "ERROR",
          errorMessage:
            "A Notaas processou esta nota em HOMOLOGAÇÃO (sem valor fiscal), mas a configuração está em PRODUÇÃO. " +
            "Use a chave do projeto de produção da Notaas e reemita.",
        };
      }
      const number = status === "validated" ? null : pickNumber(data);
      // Emitida sem chave de acesso: não há número para gravar (nunca se corta `numeroNfe`)
      // e autorizar sem número quebraria a nota — fica pendente com aviso até o número chegar.
      if (status === "issued" && !number) {
        return {
          status: "PROCESSING",
          errorMessage:
            "A Notaas ainda não informou o número da nota (chave de acesso). " +
            "A emissão segue pendente até o número estar disponível.",
        };
      }
      return {
        status: "AUTHORIZED",
        number,
        protocol: asString(data.chNFSe),
        issuedAt: data.emittedAt ? new Date(String(data.emittedAt)) : null,
        cancelPending: status === "cancelling" || outcome === "pending_analysis",
        cancelStage:
          status === "cancelling"
            ? "REQUESTED"
            : outcome === "pending_analysis"
              ? "ANALYSIS"
              : undefined,
        cancelRejected: outcome === "rejected",
      };
    }
    // queued, processing e qualquer valor novo que a Notaas venha a criar: continua aguardando.
    return { status: "PROCESSING" };
  }

  async cancel(
    settings: ProviderSettings,
    invoice: ProviderInvoiceRef,
    reason: string
  ): Promise<ProviderCancelResult> {
    if (!invoice.externalId)
      throw new AppError("Nota sem identificador na Notaas: não é possível cancelar.", 422);
    const motivo = reason.trim();
    if (motivo.length < 15 || motivo.length > 255) {
      throw new AppError("O motivo do cancelamento deve ter de 15 a 255 caracteres.", 400);
    }
    const res = await this.call(settings, "POST", "/cancelar", {
      body: { invoiceId: invoice.externalId, motivo },
    });
    if (!res.ok) throw await this.httpError(res);
    // 202: pedido na fila. A decisão do município chega depois (status `cancelled` / `cancelOutcome`).
    return { canceled: false, pending: true };
  }

  async fetchPdf(settings: ProviderSettings, invoice: { externalId: string }): Promise<Buffer> {
    const res = await this.fetchDocument(
      settings,
      `/invoices/${encodeURIComponent(invoice.externalId)}/pdf`
    );
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length === 0 || buffer.length > MAX_DOCUMENT_BYTES) {
      throw new AppError("PDF da nota indisponível na Notaas.", 502);
    }
    return buffer;
  }

  async fetchXml(
    settings: ProviderSettings,
    invoice: { externalId: string; type?: "emission" | "cancel" }
  ): Promise<string> {
    const res = await this.fetchDocument(
      settings,
      `/invoices/${encodeURIComponent(invoice.externalId)}/xml${invoice.type === "cancel" ? "?type=cancel" : ""}`
    );
    const xml = await res.text();
    if (!xml.trimStart().startsWith("<") || Buffer.byteLength(xml) > MAX_DOCUMENT_BYTES)
      throw new AppError("XML da nota indisponível na Notaas.", 502);
    return xml;
  }

  /** `dryRun` valida chave, cadastro do prestador e regras fiscais sem emitir, sem gastar crédito. */
  async testConnection(settings: ProviderSettings): Promise<{ ok: boolean; message: string }> {
    try {
      const res = await this.call(settings, "POST", "/emitir", {
        body: {
          dryRun: true,
          referencia: "teste-de-conexao",
          servico: {
            descricao: "Teste de conexão",
            ...(settings.municipalServiceCode
              ? { codigoTributacaoMunicipal: settings.municipalServiceCode }
              : {}),
            ...(toServiceCode(settings.serviceCode)
              ? { codigo: toServiceCode(settings.serviceCode) }
              : {}),
          },
          valores: { total: 1, aliquotaIss: settings.issRate },
        },
      });
      if (!res.ok) return { ok: false, message: (await this.httpError(res)).message };
      const data = await this.json(res).catch(() => ({}) as Json);
      const ambiente = asString(data.ambiente)?.toLowerCase();
      if (settings.environment === "HOMOLOGATION" && ambiente === "producao")
        return { ok: false, message: "Chave de produção em homologação." };
      if (settings.environment === "PRODUCTION" && ambiente === "homologacao") {
        return {
          ok: false,
          message:
            "A chave é de um projeto de HOMOLOGAÇÃO, mas a configuração está em PRODUÇÃO (notas sem valor fiscal).",
        };
      }
      return {
        ok: true,
        message: "Conexão válida: chave aceita e prestador configurado na Notaas.",
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : "Falha ao testar a conexão com a Notaas.",
      };
    }
  }

  // ───────────────────────── internos ─────────────────────────

  private requireKey(settings: ProviderSettings): string {
    const key = settings.notaasApiKey?.trim();
    if (!key)
      throw new AppError(
        "Chave da API da Notaas não configurada. Informe-a na configuração fiscal.",
        400
      );
    return key;
  }

  private async call(
    settings: ProviderSettings,
    method: "GET" | "POST",
    path: string,
    opts: { body?: Json; headers?: Record<string, string>; timeoutMs?: number } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {
      "x-api-key": this.requireKey(settings),
      accept: "application/json",
      ...(opts.body ? { "content-type": "application/json" } : {}),
      ...opts.headers,
    };
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        // Redirecionamentos são tratados à mão para nunca enviar a x-api-key a outro host (CDN).
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new AppError(
        "Não foi possível falar com a Notaas (rede ou tempo esgotado). Tente novamente em instantes.",
        503
      );
    }
  }

  /** XML/PDF: a Notaas pode responder 302 para um CDN público (sem a chave) ou entregar o arquivo direto. */
  private async fetchDocument(settings: ProviderSettings, path: string): Promise<Response> {
    const res = await this.call(settings, "GET", path, { timeoutMs: DOCUMENT_TIMEOUT_MS });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get("location");
      if (!location) throw new AppError("A Notaas não informou onde está o arquivo da nota.", 502);
      const target = new URL(location, `${this.baseUrl}/`);
      if (target.protocol !== "https:")
        throw new AppError("Endereço do arquivo da nota inválido.", 502);
      let cdn: Response;
      try {
        cdn = await this.fetchImpl(target.toString(), {
          method: "GET",
          redirect: "follow",
          signal: AbortSignal.timeout(DOCUMENT_TIMEOUT_MS),
        });
      } catch {
        throw new AppError(
          "Não foi possível baixar o arquivo da nota. Tente novamente em instantes.",
          503
        );
      }
      if (!cdn.ok) throw new AppError("Arquivo da nota indisponível no momento.", 502);
      return cdn;
    }
    if (!res.ok) throw await this.httpError(res);
    return res;
  }

  private async json(res: Response): Promise<Json> {
    try {
      const data = (await res.json()) as unknown;
      return data && typeof data === "object" ? (data as Json) : {};
    } catch {
      throw new AppError("Resposta inválida da Notaas.", 502);
    }
  }

  /**
   * Traduz erro HTTP da Notaas. Nunca devolve 401/403 ao nosso cliente: o front trataria como
   * sessão expirada e deslogaria o usuário por causa de uma chave de terceiro inválida.
   */
  private async httpError(res: Response): Promise<AppError> {
    const body = (await res.json().catch(() => null)) as Json | null;
    const detail = asString(body?.error) ?? asString(body?.message);
    const code = asString(body?.errorCode);
    const campos = body?.campos ? ` Campos: ${JSON.stringify(body.campos).slice(0, 300)}` : "";
    const suffix = detail ? ` (${detail}${code ? ` — ${code}` : ""})` : code ? ` (${code})` : "";

    let message: string;
    let status = 422;
    switch (true) {
      // Códigos de certificado (doc /errors): a orientação é sempre o painel da Notaas.
      // Mensagens próprias porque o detalhe cru da API não explica o que o dono precisa fazer.
      case code === "CERT_MISSING":
        message =
          "Nenhum certificado A1 válido foi encontrado para o projeto na Notaas. Envie o certificado no painel da Notaas (projeto da chave) e tente novamente.";
        break;
      case code === "CERT_EXPIRED":
        message =
          "O certificado A1 do projeto está expirado na Notaas. Renove o certificado no painel da Notaas e tente novamente.";
        break;
      case code === "CERTIFICATE_REVOKED":
        message =
          "O certificado A1 do projeto foi revogado por segurança. Envie um novo certificado no painel da Notaas.";
        break;
      case code === "HOLDER_MISMATCH":
        message =
          "O certificado enviado à Notaas não corresponde ao CNPJ/CPF do projeto. Envie o certificado correto no painel da Notaas.";
        break;
      case res.status === 400:
        message = `A Notaas recusou os dados da nota${suffix}.${campos}`;
        break;
      case res.status === 401:
        message =
          "Chave da API da Notaas ausente ou em formato inválido. Confira a configuração fiscal.";
        break;
      case res.status === 402:
        message = `Este recurso exige upgrade de plano na Notaas${suffix}.`;
        break;
      case res.status === 403 && code === "CREDIT_LIMIT":
        message = "O limite mensal de notas do plano da Notaas foi atingido.";
        break;
      case res.status === 403:
        message = `A chave da Notaas foi revogada, está sem assinatura ativa ou sem créditos${suffix}.`;
        break;
      case res.status === 404:
        message = "Nota não encontrada na Notaas.";
        break;
      case res.status === 409:
        message = `A Notaas não aceitou a operação${suffix || " (nota ainda não emitida ou chave de idempotência já usada com outros dados)"}.`;
        break;
      case res.status === 422:
        message = `Configuração incompleta na Notaas (certificado, município…)${suffix}. Ajuste no painel da Notaas.`;
        break;
      case res.status === 429:
        message = "Limite de requisições da Notaas atingido. Tente novamente em instantes.";
        status = 503;
        break;
      default:
        message = `A Notaas está indisponível no momento (HTTP ${res.status}). Tente novamente em instantes.`;
        status = 503;
    }
    return new AppError(message.slice(0, MAX_ERROR_LENGTH), status);
  }
}
