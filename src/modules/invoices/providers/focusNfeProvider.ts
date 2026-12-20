import { AppError } from "@/shared/errors/AppError";
import { normalizeDocument } from "../invoiceSchema";
import {
  focusDocumentKind,
  isFocusMunicipalityCode,
  isFocusServiceCode,
} from "../focusNfeRequirements";
import type {
  InvoiceProvider,
  ProviderCancelResult,
  ProviderInvoiceInput,
  ProviderIssueResult,
  ProviderSettings,
  ProviderStatusResult,
} from "./types";

/**
 * Adaptador da Focus NFe para NFS-e Nacional.
 *
 * Contrato usado (documentação oficial em doc.focusnfe.com.br/reference/nfse-nacional):
 * - POST   /v2/nfsen?ref=<referencia>   (emissão assíncrona)
 * - GET    /v2/nfsen/<referencia>       (consulta)
 * - DELETE /v2/nfsen/<referencia>       (cancelamento síncrono, justificativa opcional)
 * - Basic auth: token como usuário, senha vazia.
 * - Produção: https://api.focusnfe.com.br/v2
 *   Homologação: https://homologacao.focusnfe.com.br/v2
 *
 * Campos do payload: https://campos.focusnfe.com.br/nfse_nacional/EmissaoDPSXml.html
 * Nada além do documentado é enviado. O que o contrato não comprova (ex.: download
 * de XML) não é implementado.
 */

export const FOCUS_NFE_PRODUCTION_URL = "https://api.focusnfe.com.br/v2";
export const FOCUS_NFE_HOMOLOGATION_URL = "https://homologacao.focusnfe.com.br/v2";

type Json = Record<string, unknown>;
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const onlyDigits = (v: string) => v.replace(/\D/g, "");
const asString = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null;

function asObject(v: unknown): Json | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
}

async function readJson(res: Response): Promise<Json | null> {
  try {
    return asObject(await res.json());
  } catch {
    return null;
  }
}

/** Referência única da DPS por nota e tentativa: repetir a tentativa não duplica a nota. */
export function focusNfeRef(invoiceId: string, attempt: number): string {
  return `${invoiceId}-${Math.max(1, Math.trunc(attempt || 1))}`;
}

function requireToken(settings: ProviderSettings): string {
  const token = settings.focusNfeApiToken?.trim();
  if (!token) {
    throw new AppError(
      "Token da Focus NFe não configurado. Informe-o na configuração fiscal.",
      400
    );
  }
  return token;
}

function requireDps(invoice: ProviderInvoiceInput) {
  const dps = invoice.dps;
  if (
    !dps ||
    !Number.isInteger(dps.serie) ||
    !Number.isInteger(dps.numero) ||
    !dps.dataEmissao ||
    !/^\d{4}-\d{2}-\d{2}$/.test(dps.dataCompetencia)
  ) {
    throw new AppError(
      "Identificação da DPS ausente. Reabra a emissão para reservar série e número antes de enviar.",
      400
    );
  }
  return dps;
}

/**
 * Monta SOMENTE os campos documentados da DPS Nacional.
 * A presença de CPF/CNPJ aqui não afirma cadastro nem habilitação na Focus.
 */
export function buildFocusNfePayload(
  settings: ProviderSettings,
  invoice: ProviderInvoiceInput
): Json {
  const dps = requireDps(invoice);
  const document = normalizeDocument(settings.cnpj ?? "");
  const documentKind = focusDocumentKind(document);
  if (!documentKind) {
    throw new AppError(
      "A Focus exige CPF (11 dígitos) ou CNPJ numérico (14 dígitos) do prestador.",
      400
    );
  }
  const municipality = (settings.municipalityCode ?? "").trim();
  if (!isFocusMunicipalityCode(municipality)) {
    throw new AppError(
      "Informe o código IBGE do município (7 dígitos) na configuração fiscal.",
      400
    );
  }
  const serviceCode = onlyDigits(settings.serviceCode ?? "");
  if (!isFocusServiceCode(serviceCode)) {
    throw new AppError(
      "A Focus exige o código nacional do serviço com 6 dígitos na configuração fiscal.",
      400
    );
  }
  const simples = settings.focusNfeSimplesNacionalOption;
  if (simples !== 1 && simples !== 2 && simples !== 3) {
    throw new AppError(
      "Informe a opção do Simples Nacional (1, 2 ou 3) na configuração fiscal.",
      400
    );
  }
  const regime = settings.focusNfeRegimeEspecialTributacao;
  if (regime === null || regime === undefined || ![0, 1, 2, 3, 4, 5, 6, 9].includes(regime)) {
    throw new AppError("Informe o regime especial de tributação na configuração fiscal.", 400);
  }
  const iss = settings.focusNfeTributacaoIss;
  if (iss !== 1 && iss !== 2 && iss !== 3 && iss !== 4) {
    throw new AppError("Informe a tributação do ISSQN (1 a 4) na configuração fiscal.", 400);
  }

  if (settings.municipalRegistration && settings.municipalRegistration.length > 15) {
    throw new AppError(
      "A inscrição municipal excede os 15 caracteres aceitos pela Focus NFe.",
      400
    );
  }
  if (settings.legalName && settings.legalName.length > 150) {
    throw new AppError("A razão social excede os 150 caracteres aceitos pela Focus NFe.", 400);
  }

  const tomador = normalizeDocument(invoice.recipientDoc ?? "");
  if (tomador.length !== 11 && tomador.length !== 14) {
    throw new AppError(
      "A Focus exige CPF ou CNPJ do tomador. Informe o documento do cliente.",
      400
    );
  }

  return {
    data_emissao: dps.dataEmissao,
    serie_dps: dps.serie,
    numero_dps: dps.numero,
    data_competencia: dps.dataCompetencia,
    emitente_dps: 1,
    codigo_municipio_emissora: Number(municipality),
    ...(documentKind === "CPF" ? { cpf_prestador: document } : { cnpj_prestador: document }),
    ...(settings.municipalRegistration
      ? { inscricao_municipal_prestador: settings.municipalRegistration }
      : {}),
    ...(settings.legalName ? { razao_social_prestador: settings.legalName } : {}),
    codigo_municipio_prestador: Number(municipality),
    codigo_opcao_simples_nacional: simples,
    regime_especial_tributacao: regime,
    ...(tomador.length === 11 ? { cpf_tomador: tomador } : { cnpj_tomador: tomador }),
    // NIF é documento fiscal de outro país. Para tomador brasileiro identificado por
    // CPF/CNPJ ele não é exigido; "2" é o valor documentado "Não exigência do NIF".
    // O condicionamento exato do campo não está detalhado na documentação da Focus.
    motivo_ausencia_nif_tomador: 2,
    codigo_municipio_prestacao: Number(municipality),
    codigo_tributacao_nacional_iss: serviceCode,
    descricao_servico: invoice.description.slice(0, 1000),
    valor_servico: invoice.serviceValue,
    tributacao_iss: iss,
  };
}

function errorText(data: Json | null): string | null {
  const direct = asString(data?.mensagem);
  if (direct) return direct;
  const errors = Array.isArray(data?.erros) ? data.erros : [];
  const messages = errors
    .map((e) => {
      const item = asObject(e);
      const msg = asString(item?.mensagem);
      const correction = asString(item?.correcao);
      return msg ? (correction ? `${msg} (${correction})` : msg) : null;
    })
    .filter((v): v is string => Boolean(v));
  return messages.length ? messages.join("; ") : null;
}

export class FocusNfeInvoiceProvider implements InvoiceProvider {
  readonly kind = "FOCUS_NFE" as const;

  constructor(
    private readonly fetchImpl: FetchLike = (url, init) => globalThis.fetch(url, init),
    private readonly baseUrl?: string
  ) {}

  private base(settings: ProviderSettings): string {
    return (
      this.baseUrl ??
      (settings.environment === "PRODUCTION"
        ? FOCUS_NFE_PRODUCTION_URL
        : FOCUS_NFE_HOMOLOGATION_URL)
    ).replace(/\/+$/, "");
  }

  private async request(
    settings: ProviderSettings,
    path: string,
    init: { method: string; body?: string }
  ): Promise<Response> {
    const token = requireToken(settings);
    try {
      return await this.fetchImpl(`${this.base(settings)}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${token}:`).toString("base64")}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        ...(init.body ? { body: init.body } : {}),
      });
    } catch {
      throw new AppError(
        "Não foi possível falar com a Focus NFe (rede ou tempo esgotado). Tente novamente em instantes.",
        502
      );
    }
  }

  async issue(
    settings: ProviderSettings,
    invoice: ProviderInvoiceInput
  ): Promise<ProviderIssueResult> {
    const payload = buildFocusNfePayload(settings, invoice);
    const ref = focusNfeRef(invoice.id, invoice.attempt);
    const res = await this.request(settings, `/nfsen?ref=${encodeURIComponent(ref)}`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const data = await readJson(res);

    if (res.status === 202 || res.status === 200) {
      const status = asString(data?.status);
      if (status === "autorizado") {
        return {
          status: "AUTHORIZED",
          externalId: ref,
          number: asString(data?.numero),
          pdfUrl: asString(data?.url_danfse),
        };
      }
      if (status === "erro_autorizacao" || status === "negado") {
        return {
          status: "REJECTED",
          externalId: ref,
          errorMessage: errorText(data) ?? "A Focus rejeitou a emissão da nota.",
        };
      }
      // A resposta de aceite documentada é `processando_autorizacao`.
      return {
        status: "PROCESSING",
        externalId: ref,
        protocol: asString(data?.protocolo),
      };
    }

    if (res.status === 400 || res.status === 422) {
      const message = errorText(data) ?? `A Focus recusou a emissão (HTTP ${res.status}).`;
      // Exemplo documentado de 422: "Já existe um DPS com esta referência."
      // Nesse caso o DPS EXISTE: consultar é o correto; reenviar como rejeitada duplicaria.
      if (res.status === 422 && /j[aá] existe um dps com esta refer[eê]ncia/i.test(message)) {
        return {
          status: "PROCESSING",
          externalId: ref,
          errorMessage: "A Focus informou que a referência já existe; consultando a nota.",
        };
      }
      return { status: "REJECTED", externalId: null, errorMessage: message.slice(0, 1000) };
    }

    throw this.httpError(res.status, data);
  }

  async getStatus(
    settings: ProviderSettings,
    invoice: { externalId: string }
  ): Promise<ProviderStatusResult> {
    const ref = invoice.externalId?.trim();
    if (!ref) throw new AppError("Nota sem referência na Focus NFe.", 422);
    const res = await this.request(settings, `/nfsen/${encodeURIComponent(ref)}`, {
      method: "GET",
    });
    const data = await readJson(res);
    if (res.status === 404) throw new AppError("Nota não encontrada na Focus NFe.", 404);
    if (!res.ok) throw this.httpError(res.status, data);

    const status = asString(data?.status);
    const issuedAt = asString(data?.data_emissao);
    const parsedDate = issuedAt ? new Date(issuedAt) : null;
    const common = {
      number: asString(data?.numero),
      pdfUrl: asString(data?.url_danfse),
      issuedAt: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null,
    };

    switch (status) {
      case "processando_autorizacao":
        return { status: "PROCESSING", protocol: asString(data?.protocolo) };
      case "autorizado":
        return { status: "AUTHORIZED", ...common };
      case "cancelado":
        return { status: "CANCELED", ...common };
      case "negado":
        return {
          status: "REJECTED",
          ...common,
          errorMessage: errorText(data) ?? "A Focus negou a autorização da nota.",
        };
      case "erro_autorizacao":
        return {
          status: "ERROR",
          ...common,
          errorMessage: errorText(data) ?? "Erro de autorização na Focus NFe.",
        };
      default:
        // Estado não documentado: não inventamos mapeamento nem gravamos estado.
        throw new AppError("A Focus NFe devolveu um status não documentado para a nota.", 502);
    }
  }

  async cancel(
    settings: ProviderSettings,
    invoice: { id: string; externalId: string | null; number: string | null },
    reason: string
  ): Promise<ProviderCancelResult> {
    const ref = invoice.externalId?.trim();
    if (!ref) {
      return { canceled: false, errorMessage: "Nota sem referência na Focus NFe." };
    }
    const res = await this.request(settings, `/nfsen/${encodeURIComponent(ref)}`, {
      method: "DELETE",
      body: JSON.stringify({ justificativa: reason.slice(0, 255) }),
    });
    const data = await readJson(res);
    if (res.status === 404) {
      return { canceled: false, errorMessage: "Nota não encontrada na Focus NFe." };
    }
    if (!res.ok) throw this.httpError(res.status, data);

    const status = asString(data?.status);
    if (status === "cancelado") return { canceled: true };
    if (status === "erro_cancelamento") {
      return {
        canceled: false,
        errorMessage: errorText(data) ?? "A Focus recusou o cancelamento da nota.",
      };
    }
    throw new AppError("A Focus NFe devolveu uma resposta não documentada ao cancelamento.", 502);
  }

  /** DANFSe: consulta a nota e baixa `url_danfse` (URL documentada no retorno). */
  async fetchPdf(settings: ProviderSettings, invoice: { externalId: string }): Promise<Buffer> {
    const status = await this.getStatus(settings, invoice);
    if (!status.pdfUrl) {
      throw new AppError("A Focus ainda não disponibilizou o DANFSe desta nota.", 404);
    }
    // A URL do DANFSe é um armazenamento externo: o token da Focus NÃO é enviado a ela.
    let res: Response;
    try {
      res = await this.fetchImpl(status.pdfUrl, { method: "GET" });
    } catch {
      throw new AppError("Não foi possível baixar o DANFSe da Focus NFe.", 502);
    }
    if (!res.ok) throw new AppError("Não foi possível baixar o DANFSe da Focus NFe.", 502);
    const pdf = Buffer.from(await res.arrayBuffer());
    if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-")
      throw new AppError("A Focus retornou um DANFSe em formato inválido.", 502);
    return pdf;
  }

  /**
   * Sem endpoint documentado de teste de credenciais na NFS-e Nacional, isto valida
   * apenas a configuração local e diz explicitamente o que NÃO foi verificado.
   */
  async testConnection(settings: ProviderSettings): Promise<{ ok: boolean; message: string }> {
    if (!settings.focusNfeApiToken?.trim()) {
      return { ok: false, message: "Token da Focus NFe não configurado." };
    }
    if (!focusDocumentKind(settings.cnpj ?? "")) {
      return { ok: false, message: "Informe CPF (11) ou CNPJ numérico (14) do prestador." };
    }
    if (!isFocusMunicipalityCode(settings.municipalityCode)) {
      return { ok: false, message: "Informe o código IBGE do município (7 dígitos)." };
    }
    return {
      ok: true,
      message:
        "Configuração local completa. O token e o cadastro do prestador na Focus NÃO foram verificados: não há endpoint de teste documentado para NFS-e Nacional; a validação ocorre no primeiro envio.",
    };
  }

  private httpError(status: number, data: Json | null): AppError {
    const detail = errorText(data);
    if (status === 401 || status === 403) {
      return new AppError(
        "Token da Focus NFe inválido ou sem permissão. Confira a configuração fiscal.",
        400
      );
    }
    if (status === 429) {
      return new AppError("Limite de requisições da Focus NFe atingido. Tente novamente.", 502);
    }
    const suffix = detail ? `: ${detail.slice(0, 300)}` : "";
    return new AppError(`A Focus NFe não aceitou a operação (HTTP ${status})${suffix}.`, 502);
  }
}
