import { AppError } from "@/shared/errors/AppError";
import { createHash } from "node:crypto";
import { encrypt, decrypt } from "@/shared/utils/encryption";
import type { Prisma, TaxInvoice, TaxInvoiceSettings, TaxInvoiceStatus } from "@prisma/client";
import { z } from "zod";
import { InvoiceRepository, RESEND_LIMIT_PER_CHANNEL } from "./invoiceRepository";
import { CertificateError, readCertificate, readCertificateExpiry } from "./certificate";
import { uploadNotaasCertificate } from "./providers/notaasCertificate";
import { getModuleLogger } from "@/shared/utils/logger";
import { publishRealtime } from "@/shared/services/realtimeService";
import {
  resolveInvoiceProvider,
  type InvoiceProvider,
  type ProviderSettings,
  type ProviderStatusResult,
} from "./providers";
import { buildSimplePdf } from "./minimalPdf";
import { invoiceResendChannels, type ResendChannels } from "./invoiceResendChannels";
import { agendaiEmailBase } from "@/modules/email/templates/agendaiEmailLayout";
import type { SendEmailInput } from "@/shared/container/providers/EmailProvider/IEmailProvider";
import { verifyProject } from "./fiscalAdmin";
import {
  serviceTaxesSchema,
  isValidCnpj,
  isValidNationalServiceCode,
  normalizeDocument,
  normalizeBrazilPhone,
} from "./invoiceSchema";
import {
  evaluateFocusNfeRequirements,
  focusDocumentKind,
  isFocusServiceCode,
  pendingFocusRequirements,
  type FocusEmissionContext,
  type FocusRequirement,
} from "./focusNfeRequirements";
import type {
  FiscalSettingsInput,
  FrontInvoiceStatus,
  IssueInvoiceInput,
  ListInvoicesQuery,
} from "./invoiceSchema";

const MAX_CERT_BYTES = 512 * 1024;
/** Quantas notas "processando" a listagem sincroniza com o provedor por requisição. */
const MAX_SYNC_PER_LIST = 10;
/** Reconciliação: só notas paradas há mais que isso (evita competir com a emissão recém-enviada). */
const RECONCILE_MIN_AGE_MS = 60_000;
const RECONCILE_BATCH = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Referência de uma nota extraída do webhook do provedor (o conteúdo do status NÃO é confiado). */
export interface InvoiceWebhookRef {
  /** `invoiceId` da Notaas. */
  externalId?: string | null;
  /** `referencia` enviada na emissão (= id da nota no Agenda Já). */
  reference?: string | null;
}

export type InvoiceWebhookOutcome = "ignored" | "unchanged" | "updated";

const log = getModuleLogger("invoices");

type ProviderKind = "SIMULATED" | "NOTAAS" | "FOCUS_NFE";
type ProviderFactory = (kind: ProviderKind) => InvoiceProvider;

/** Banco → front. ERROR vira REJECTED (a tela mostra o motivo e oferece reemitir). */
const STATUS_TO_FRONT: Record<TaxInvoiceStatus, FrontInvoiceStatus> = {
  PENDING: "DRAFT",
  PROCESSING: "PROCESSING",
  AUTHORIZED: "ISSUED",
  REJECTED: "REJECTED",
  ERROR: "REJECTED",
  CANCELED: "CANCELED",
};

/** Front → banco (usado nos filtros da listagem). */
const STATUS_FROM_FRONT: Record<FrontInvoiceStatus, TaxInvoiceStatus[]> = {
  DRAFT: ["PENDING"],
  PROCESSING: ["PROCESSING"],
  ISSUED: ["AUTHORIZED"],
  REJECTED: ["REJECTED", "ERROR"],
  CANCELED: ["CANCELED"],
};

const toCents = (reais: number) => Math.round(reais * 100);

/**
 * Aviso gravado enquanto o município analisa o cancelamento (`cancelOutcome: pending_analysis`).
 * Vai para `errorMessage` porque a nota segue `AUTHORIZED` e não existe coluna de estágio — o DTO
 * o devolve como `cancelStage: "ANALYSIS"` (mesmo canal do `pendingNotice`, Fase 3).
 */
export const CANCEL_ANALYSIS_NOTICE =
  "O município está analisando o pedido de cancelamento. A nota continua válida até a decisão.";

/** Rótulo do status do banco em português (mensagens de recusa de reenvio). */
const STATUS_PT: Record<TaxInvoiceStatus, string> = {
  PENDING: "pendente",
  PROCESSING: "em processamento",
  AUTHORIZED: "emitida",
  REJECTED: "rejeitada",
  ERROR: "rejeitada",
  CANCELED: "cancelada",
};

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c
  );

const isPdfBuffer = (b: Buffer | null | undefined): b is Buffer =>
  Boolean(b && b.length > 4 && b.subarray(0, 4).toString("latin1") === "%PDF");

/**
 * Requisitos locais da Focus a partir da configuração salva. A lista NÃO afirma
 * cadastro/habilitação: o que não é verificável aparece como NOT_VERIFIED ou DECLARED.
 */
function focusRequirementsFor(
  s: Pick<
    TaxInvoiceSettings,
    | "cnpj"
    | "focusNfeApiTokenEnc"
    | "municipalityCode"
    | "focusNfeSimplesNacionalOption"
    | "focusNfeRegimeEspecialTributacao"
    | "focusNfeTributacaoIss"
    | "focusNfePrestadorDeclared"
    | "focusNfeCncDeclared"
    | "municipalRegistration"
  >,
  context: FocusEmissionContext = {}
): FocusRequirement[] {
  return evaluateFocusNfeRequirements(
    {
      document: s.cnpj,
      apiTokenConfigured: Boolean(s.focusNfeApiTokenEnc),
      municipalityCode: s.municipalityCode,
      simplesNacionalOption: s.focusNfeSimplesNacionalOption,
      regimeEspecialTributacao: s.focusNfeRegimeEspecialTributacao,
      tributacaoIss: s.focusNfeTributacaoIss,
      prestadorDeclared: s.focusNfePrestadorDeclared,
      cncDeclared: s.focusNfeCncDeclared,
      municipalRegistration: s.municipalRegistration,
    },
    context
  );
}

export function toSettingsDto(s: TaxInvoiceSettings | null) {
  const hasCertificate = Boolean(s?.certificateEnc);
  const notaasKeyConfigured = Boolean(s?.notaasApiKeyEnc);
  const focusNfeKeyConfigured = Boolean(s?.focusNfeApiTokenEnc);
  const provider = s?.provider ?? "SIMULATED";
  const document = s?.cnpj ?? "";
  const documentType = document.length === 11 ? "CPF" : document.length === 14 ? "CNPJ" : null;
  const focusRequirements: FocusRequirement[] =
    s && provider === "FOCUS_NFE" ? focusRequirementsFor(s) : [];
  const focusPending = pendingFocusRequirements(focusRequirements);
  const focusDeclared = focusRequirements.filter((r) => r.status === "DECLARED");
  const focusUnverified = focusRequirements.filter((r) => r.status === "NOT_VERIFIED");
  let integrationStatus: "NOT_CONFIGURED" | "IN_REVIEW" | "ACTIVE" = "NOT_CONFIGURED";
  if (s?.enabled) {
    // Provedor real sem credencial ainda não pode emitir: fica "em análise".
    if (provider === "SIMULATED") integrationStatus = "ACTIVE";
    else if (provider === "NOTAAS")
      integrationStatus = notaasKeyConfigured && s.projectId ? "ACTIVE" : "IN_REVIEW";
    else
      integrationStatus =
        focusNfeKeyConfigured && focusPending.length === 0 ? "ACTIVE" : "IN_REVIEW";
  }
  return {
    autoIssue: s?.autoIssue ?? false,
    autoEmail: s?.autoEmail ?? false,
    autoWhatsapp: s?.autoWhatsapp ?? false,
    serviceTaxes: s?.serviceTaxes ?? [],
    projectId: s?.projectId ?? null,
    legalName: s?.legalName ?? "",
    cnpj: s?.cnpj ?? "",
    municipalRegistration: s?.municipalRegistration ?? "",
    taxRegime: (s?.taxRegime as FiscalRegime | null) ?? "SIMPLES_NACIONAL",
    serviceCode: s?.serviceCode ?? "",
    municipalServiceCode: s?.municipalServiceCode ?? "",
    issRate: s ? Number(s.issRate) : 0,
    city: s?.city ?? "",
    state: s?.state ?? "",
    integrationStatus,
    certificateUploaded: hasCertificate,
    // Validade (notAfter) lida do PKCS#12; ISO para o front calcular os dias no fuso de SP.
    certificateExpiresAt: s?.certificateExpiresAt ? s.certificateExpiresAt.toISOString() : null,
    // Extras úteis (o front ignora): provedor e ambiente atuais.
    enabled: s?.enabled ?? false,
    provider: s?.provider ?? "SIMULATED",
    environment: s?.environment ?? "HOMOLOGATION",
    certificateFileName: s?.certificateFileName ?? null,
    // A chave nunca volta ao front: só o fato de existir.
    notaasKeyConfigured,
    // ── Focus NFe (NFS-e Nacional) ──
    documentType,
    focusNfeKeyConfigured,
    municipalityCode: s?.municipalityCode ?? "",
    focusNfeSerie: s?.focusNfeSerie ?? 1,
    focusNfeSimplesNacionalOption: s?.focusNfeSimplesNacionalOption ?? null,
    focusNfeRegimeEspecialTributacao: s?.focusNfeRegimeEspecialTributacao ?? null,
    focusNfeTributacaoIss: s?.focusNfeTributacaoIss ?? null,
    focusNfePrestadorDeclared: s?.focusNfePrestadorDeclared ?? false,
    focusNfeCncDeclared: s?.focusNfeCncDeclared ?? false,
    // A lista de PENDÊNCIAS é omitida quando vazia e reaparece se algo voltar a faltar.
    ...(focusPending.length ? { pendingRequirements: focusPending } : {}),
    // Verificação separada: o que é declaração do usuário e o que não pôde ser verificado.
    ...(provider === "FOCUS_NFE"
      ? {
          focusVerification: {
            eligibility: s?.focusNfePrestadorDeclared ? "DECLARED" : "NOT_VERIFIED",
            declared: focusDeclared,
            notVerified: focusUnverified,
          },
        }
      : {}),
  };
}

type FiscalRegime = "MEI" | "SIMPLES_NACIONAL" | "LUCRO_PRESUMIDO" | "LUCRO_REAL";

interface StoredItem {
  description: string;
  quantity: number;
  unitAmountCents: number;
}

function readItems(i: TaxInvoice): StoredItem[] {
  if (Array.isArray(i.items) && i.items.length > 0) return i.items as unknown as StoredItem[];
  // Notas criadas antes dos itens existirem: um item único com o total.
  return [
    { description: i.description, quantity: 1, unitAmountCents: toCents(Number(i.serviceValue)) },
  ];
}

export function toInvoiceDto(
  i: TaxInvoice,
  extra: { customerPhone?: string | null; environment?: "HOMOLOGATION" | "PRODUCTION" } = {}
) {
  const status = STATUS_TO_FRONT[i.status];
  const hasPdf = Boolean(i.pdfUrl) || i.status === "AUTHORIZED" || i.status === "CANCELED";
  const failed = i.status === "REJECTED" || i.status === "ERROR";
  // A Focus NFS-e Nacional não documenta download de XML: não oferecemos um link que daria 404.
  const snapshotProvider = (i.fiscalSnapshot as { provider?: unknown } | null)?.provider;
  const xmlAvailable =
    Boolean(i.xmlContent) ||
    (isRealProviderInvoice(i) && hasPdf && snapshotProvider !== "FOCUS_NFE");
  return {
    id: i.id,
    competence: i.competence,
    number: i.number,
    status,
    customerName: i.recipientName,
    customerDocument: i.recipientDoc,
    customerEmail: i.recipientEmail,
    // Telefone do cliente (via agendamento): o front confirma o destinatário do reenvio por WhatsApp.
    customerPhone: extra.customerPhone ?? null,
    items: readItems(i),
    totalCents: toCents(Number(i.serviceValue)),
    issuedAt: i.issuedAt,
    createdAt: i.createdAt,
    rejectionReason: failed ? i.errorMessage : null,
    cancelReason: i.cancelReason,
    // Endpoints autenticados; o front baixa via `invoicesApi.download`.
    pdfUrl: hasPdf ? `/api/invoices/${i.id}/pdf` : null,
    xmlUrl: xmlAvailable ? `/api/invoices/${i.id}/xml` : null,
    cancellationXmlUrl:
      i.status === "CANCELED" && isRealProviderInvoice(i)
        ? `/api/invoices/${i.id}/xml?type=cancel`
        : null,
    appointmentId: i.appointmentId,
    // Nota válida com pedido de cancelamento aguardando a decisão do município.
    cancelPending: i.status === "AUTHORIZED" && Boolean(i.cancelRequestedAt),
    // Estágio do cancelamento (pedido registrado × em análise) — derivado do aviso gravado
    // no sync, porque o banco não tem coluna de estágio (ver CANCEL_ANALYSIS_NOTICE).
    cancelStage:
      i.status === "AUTHORIZED" && i.cancelRequestedAt
        ? i.errorMessage === CANCEL_ANALYSIS_NOTICE
          ? "ANALYSIS"
          : "REQUESTED"
        : null,
    // Aviso após o município indeferir um cancelamento (a nota segue válida).
    cancelNotice: i.status === "AUTHORIZED" && !i.cancelRequestedAt ? i.errorMessage : null,
    // Aviso do provedor enquanto a nota processa (ex.: emitida ainda sem número).
    pendingNotice: i.status === "PROCESSING" ? i.errorMessage : null,
    // Cancelamento efetivado (a data é a que a Notaas informa em `cancelledAt`, quando sincroniza).
    canceledAt: i.canceledAt,
    // O ambiente salvo na emissão tem precedência sobre a configuração atual.
    homologationNotice:
      (i.status === "AUTHORIZED" || i.status === "CANCELED") &&
      (!isRealProviderInvoice(i) ||
        ((i.fiscalSnapshot as { environment?: string } | null)?.environment ??
          extra.environment) === "HOMOLOGATION"),
    // Estado do envio automático por canal (o detalhe mostra pendente/enviado/falhou).
    autoEmailStatus: readAutoStatus(i, "EMAIL"),
    autoWhatsappStatus: readAutoStatus(i, "WHATSAPP"),
  };
}

/** Notas do provedor simulado têm externalId "SIM-...": o resto veio de um provedor real. */
const isRealProviderInvoice = (i: TaxInvoice): i is TaxInvoice & { externalId: string } =>
  Boolean(i.externalId) && !i.externalId!.startsWith("SIM-");

export type AutoChannel = "EMAIL" | "WHATSAPP" | "OWNER_WHATSAPP" | "OWNER_XML";

/** Estados do envio automático por canal gravados em `tax_invoices.autoDelivery`. */
export type AutoSendStatus = "PENDING" | "SENT" | "FAILED";

/**
 * Estado do envio automático de um canal na nota (JSON `autoDelivery`).
 * Registro ausente ou valor fora do padrão vira `null` (nada pendente a exibir).
 */
export function readAutoStatus(
  invoice: { autoDelivery: unknown } | null,
  channel: AutoChannel
): AutoSendStatus | null {
  const entry = (invoice?.autoDelivery as Record<string, { status?: unknown }> | null)?.[channel];
  const status = entry?.status;
  return status === "PENDING" || status === "SENT" || status === "FAILED" ? status : null;
}

/**
 * Novo valor de `autoDelivery` com o estado do canal gravado (`null` remove o
 * registro). Os demais canais são preservados — os dois estados vivem no mesmo JSON.
 */
export function withAutoStatus(
  invoice: { autoDelivery: unknown } | null,
  channel: AutoChannel,
  status: AutoSendStatus | null
): Prisma.InputJsonObject {
  const current: Record<string, Prisma.InputJsonValue> = {
    ...((invoice?.autoDelivery as Record<string, Prisma.InputJsonValue> | null) ?? {}),
  };
  if (status) current[channel] = { status, updatedAt: new Date().toISOString() };
  else delete current[channel];
  return current;
}

/** "AAAA-MM-DD" vira "DD/MM/AAAA"; outros formatos (ex.: "AAAA-MM") ficam como estão. */
function formatCompetence(value: string): string {
  return value.replace(/^(\d{4})-(\d{2})-(\d{2}).*$/, "$3/$2/$1");
}

const brl = (value: number) =>
  `R$ ${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Cópia do dono: todos os dados gravados na nota, inclusive CPF/CNPJ do cliente. */
function ownerCaption(
  invoice: TaxInvoice,
  simulated: boolean,
  salonName: string | null,
  customerPhone: string | null
): string {
  const snap = (invoice.fiscalSnapshot ?? {}) as {
    cnpj?: string;
    serviceCode?: string;
    municipalServiceCode?: string;
    issRate?: number;
    environment?: string;
  };
  const rows: Array<[string, string | null | undefined]> = [
    ["Número", invoice.number],
    ["Protocolo", invoice.protocol],
    ["Emissão", invoice.issuedAt?.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })],
    ["Competência", invoice.competence && formatCompetence(invoice.competence)],
    ["Ambiente", snap.environment === "PRODUCTION" ? "Produção" : "Homologação"],
    ["Emitente", salonName],
    ["CNPJ do emitente", snap.cnpj],
    ["Cliente", invoice.recipientName],
    ["CPF/CNPJ do cliente", invoice.recipientDoc],
    ["E-mail do cliente", invoice.recipientEmail],
    ["Telefone do cliente", customerPhone],
    ["Código do serviço", snap.serviceCode],
    ["Código municipal", snap.municipalServiceCode],
  ];
  return [
    simulated ? "Cópia da nota fiscal — sem valor fiscal." : "Cópia da nota fiscal emitida.",
    ...rows.filter(([, v]) => Boolean(v)).map(([k, v]) => `${k}: ${v}`),
    "Itens:",
    ...readItems(invoice).map(
      (it) =>
        `- ${it.quantity}x ${it.description}: ${brl(it.unitAmountCents / 100)} cada, ` +
        `total ${brl((it.quantity * it.unitAmountCents) / 100)}`
    ),
    `Valor total: ${brl(Number(invoice.serviceValue))}`,
    ...(snap.issRate !== undefined
      ? [`Alíquota do ISS: ${snap.issRate.toLocaleString("pt-BR")}%`]
      : []),
    `Valor do ISS: ${brl(Number(invoice.issValue))}`,
  ].join("\n");
}

/**
 * Legenda do WhatsApp no reenvio (manual e automático): nome do salão, cliente,
 * número, serviço, valor, emissão no fuso America/Sao_Paulo, competência e
 * protocolo — só o que existe é exibido. NUNCA inclui CPF/CNPJ. Nota simulada
 * ou emitida em homologação é marcada como "sem valor fiscal"; o PDF vai anexado.
 */
function resendCaption(invoice: TaxInvoice, simulated: boolean, salonName: string | null): string {
  const lines: string[] = [];
  if (salonName) lines.push(salonName);
  const head = invoice.number ? `Nota fiscal nº ${invoice.number}` : "Nota fiscal";
  lines.push(simulated ? `${head} — sem valor fiscal.` : `${head}.`);
  lines.push(`Cliente: ${invoice.recipientName}`);
  if (invoice.description) lines.push(`Serviço: ${invoice.description}`);
  lines.push(
    `Valor: R$ ${Number(invoice.serviceValue).toLocaleString("pt-BR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`
  );
  if (invoice.issuedAt)
    lines.push(
      `Emissão: ${invoice.issuedAt
        .toLocaleString("pt-BR", {
          timeZone: "America/Sao_Paulo",
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        })
        .replace(", ", " ")}`
    );
  if (invoice.competence) lines.push(`Competência: ${formatCompetence(invoice.competence)}`);
  if (invoice.protocol) lines.push(`Protocolo: ${invoice.protocol}`);
  lines.push("PDF da nota em anexo.");
  return lines.join("\n");
}

/** E-mail do reenvio com o PDF anexado. Assunto e corpo marcam nota simulada como sem valor fiscal. */
function buildResendEmail(
  invoice: TaxInvoice,
  to: string,
  pdf: Buffer,
  simulated: boolean,
  fileName: string
): SendEmailInput {
  const numberLabel = invoice.number ? `nº ${invoice.number}` : "sem número";
  const subject = simulated
    ? `Nota fiscal SIMULADA - sem valor fiscal (${numberLabel})`
    : `Nota fiscal ${numberLabel} - ${invoice.recipientName}`;
  const simulatedWarning = simulated
    ? `<p style="margin:0 0 12px;"><strong>Documento simulado, sem valor fiscal.</strong> Esta nota foi emitida em modo de teste pelo Agenda Já.</p>`
    : "";
  const html = agendaiEmailBase({
    title: simulated ? "Nota fiscal simulada (sem valor fiscal)" : `Nota fiscal ${numberLabel}`,
    bodyHtml: [
      `<p style="margin:0 0 12px;">Olá, <strong>${escapeHtml(invoice.recipientName)}</strong>.</p>`,
      `<p style="margin:0 0 12px;">Segue em anexo a nota fiscal de <strong>${escapeHtml(
        invoice.description
      )}</strong> no valor de <strong>R$ ${Number(invoice.serviceValue).toFixed(2)}</strong>.</p>`,
      simulatedWarning,
      `<p style="margin:0;color:#6b7280;font-size:13px;">Protocolo: ${escapeHtml(
        invoice.protocol ?? "-"
      )} — emitida em ${invoice.issuedAt ? invoice.issuedAt.toISOString() : "-"}.</p>`,
    ].join(""),
  });
  const text = [
    `Olá, ${invoice.recipientName}.`,
    `Segue em anexo a nota fiscal de ${invoice.description} no valor de R$ ${Number(
      invoice.serviceValue
    ).toFixed(2)}.`,
    ...(simulated ? ["Documento simulado, sem valor fiscal."] : []),
    `Protocolo: ${invoice.protocol ?? "-"}`,
  ].join("\n");
  return {
    to,
    subject,
    html,
    text,
    template: "invoice_resent",
    metadata: { invoiceId: invoice.id },
    attachments: [
      { filename: fileName, contentBase64: pdf.toString("base64"), contentType: "application/pdf" },
    ],
  };
}

/** Data de hoje em São Paulo como AAAA-MM-DD (competência padrão da DPS). */
export function todayInSaoPaulo(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
}

/** Início do mês corrente no fuso de Brasília (UTC-3), em UTC. */
export function startOfMonthBrt(now = new Date()): Date {
  const brt = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  return new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), 1, 3));
}

export class InvoiceUseCases {
  private reconcileAfterId?: string;
  constructor(
    private repo = new InvoiceRepository(),
    private providerFactory: ProviderFactory = resolveInvoiceProvider,
    private channels: ResendChannels = invoiceResendChannels
  ) {}

  async getSettings(barbershopId: string) {
    const settings = await this.withCertificateExpiry(
      barbershopId,
      await this.repo.getSettings(barbershopId)
    );
    return toSettingsDto(settings);
  }

  async updateSettings(barbershopId: string, input: FiscalSettingsInput) {
    const current = await this.withCertificateExpiry(
      barbershopId,
      await this.repo.getSettings(barbershopId)
    );
    if (current?.projectId && (input.notaasApiKey || input.cnpj !== current.cnpj))
      throw new AppError("Projeto gerenciado. Solicite alteração ao administrador.", 409);
    const provider = input.provider ?? current?.provider ?? "SIMULATED";
    const documentChanged = Boolean(current && current.cnpj !== input.cnpj);
    const environmentChanged = Boolean(
      current && input.environment && input.environment !== current.environment
    );
    if (
      provider === "FOCUS_NFE" &&
      environmentChanged &&
      current?.focusNfeApiTokenEnc &&
      !input.focusNfeApiToken
    )
      throw new AppError("Informe o token Focus do novo ambiente antes de trocar.", 400);
    if (provider === "NOTAAS" && !isValidCnpj(input.cnpj))
      throw new AppError("A Notaas exige CNPJ do prestador (14 caracteres).", 400);
    if (provider === "FOCUS_NFE" && !focusDocumentKind(input.cnpj))
      throw new AppError(
        "A Focus exige CPF (11 dígitos) ou CNPJ numérico (14 dígitos) do prestador.",
        400
      );
    if (
      input.serviceTaxes?.length &&
      !(await this.repo.checkServices(
        barbershopId,
        input.serviceTaxes.map((r) => r.serviceId)
      ))
    )
      throw new AppError("Serviço inválido para este estabelecimento.", 400);
    const saved = await this.repo.upsertSettings(
      barbershopId,
      {
        autoIssue: input.autoIssue,
        autoEmail: input.autoEmail,
        autoWhatsapp: input.autoWhatsapp,
        serviceTaxes: input.serviceTaxes,
        enabled: input.enabled ?? current?.enabled ?? true,
        provider,
        environment: input.environment ?? current?.environment ?? "HOMOLOGATION",
        cnpj: input.cnpj,
        legalName: input.legalName,
        municipalRegistration: input.municipalRegistration || null,
        serviceCode: input.serviceCode || null,
        ...(input.municipalServiceCode !== undefined
          ? { municipalServiceCode: input.municipalServiceCode || null }
          : {}),
        ...(current && current.cnpj !== input.cnpj
          ? {
              notaasApiKeyEnc: null,
              focusNfeApiTokenEnc: null,
              certificateEnc: null,
              certificatePasswordEnc: null,
              certificateFileName: null,
              certificateExpiresAt: null,
              certificateUploadedAt: null,
              // Declarações valem para o documento anterior; não herdam para o novo.
              focusNfePrestadorDeclared: false,
              focusNfeCncDeclared: false,
            }
          : {}),
        taxRegime: input.taxRegime,
        city: input.city || null,
        state: input.state,
        issRate: input.issRate,
        // Só troca a chave quando uma nova foi informada; omitir mantém a salva.
        ...(input.notaasApiKey ? { notaasApiKeyEnc: encrypt(input.notaasApiKey) } : {}),
        ...(environmentChanged ? { focusNfeApiTokenEnc: null } : {}),
        ...(input.focusNfeApiToken ? { focusNfeApiTokenEnc: encrypt(input.focusNfeApiToken) } : {}),
        ...(input.municipalityCode !== undefined
          ? { municipalityCode: input.municipalityCode || null }
          : {}),
        ...(input.focusNfeSerie !== undefined ? { focusNfeSerie: input.focusNfeSerie } : {}),
        ...(input.focusNfeSimplesNacionalOption !== undefined
          ? { focusNfeSimplesNacionalOption: input.focusNfeSimplesNacionalOption }
          : {}),
        ...(input.focusNfeRegimeEspecialTributacao !== undefined
          ? { focusNfeRegimeEspecialTributacao: input.focusNfeRegimeEspecialTributacao }
          : {}),
        ...(input.focusNfeTributacaoIss !== undefined
          ? { focusNfeTributacaoIss: input.focusNfeTributacaoIss }
          : {}),
        ...(!documentChanged && input.focusNfePrestadorDeclared !== undefined
          ? { focusNfePrestadorDeclared: input.focusNfePrestadorDeclared }
          : {}),
        ...(!documentChanged && input.focusNfeCncDeclared !== undefined
          ? { focusNfeCncDeclared: input.focusNfeCncDeclared }
          : {}),
      },
      current?.updatedAt
    );
    return toSettingsDto(saved);
  }

  /** Valida chave e cadastro na Notaas com `dryRun` (não emite nota nem gasta crédito). */
  async testConnection(barbershopId: string) {
    const settings = await this.repo.getSettings(barbershopId);
    if (!settings)
      throw new AppError("Salve a configuração fiscal antes de testar a conexão.", 400);
    if (settings.provider === "SIMULATED") {
      return { ok: true, message: "Modo de teste (simulado): não há conexão externa a validar." };
    }
    if (settings.provider === "FOCUS_NFE") {
      const focus = this.providerFactory("FOCUS_NFE");
      if (!focus.testConnection)
        throw new AppError("Este provedor não permite testar a conexão.", 400);
      return focus.testConnection(this.providerSettings(settings, 0));
    }
    if (!settings.notaasApiKeyEnc)
      throw new AppError("Vincule o projeto Notaas no painel administrativo antes de testar.", 400);
    const provider = this.providerFactory("NOTAAS");
    if (settings.projectId) await verifyProject(settings);
    if (!provider.testConnection)
      throw new AppError("Este provedor não permite testar a conexão.", 400);
    return provider.testConnection(this.providerSettings(settings, 0));
  }

  async uploadCertificate(
    barbershopId: string,
    file: { filename: string; buffer: Buffer },
    password: string
  ) {
    const settings = await this.repo.getSettings(barbershopId);
    if (!settings)
      throw new AppError("Salve a configuração fiscal antes de enviar o certificado.", 400);
    if (settings.provider === "FOCUS_NFE") {
      throw new AppError(
        "A Focus NFe gerencia o certificado digital no painel dela; não envie certificado por aqui.",
        400
      );
    }
    if (!/\.(pfx|p12)$/i.test(file.filename)) {
      throw new AppError("O certificado deve ser um arquivo .pfx ou .p12.", 400);
    }
    if (file.buffer.length === 0 || file.buffer.length > MAX_CERT_BYTES) {
      throw new AppError("Arquivo de certificado inválido ou grande demais (máx. 512 KB).", 400);
    }
    if (!password) throw new AppError("Informe a senha do certificado.", 400);

    // Abre o PKCS#12 antes de gravar: senha errada, arquivo inválido ou vencido não salvam nada.
    let certificate: ReturnType<typeof readCertificate>;
    try {
      certificate = readCertificate(file.buffer, password);
    } catch (err) {
      if (err instanceof CertificateError) throw new AppError(err.message, 400);
      log.warn({ err }, "Falha inesperada ao ler certificado A1");
      throw new AppError("Não foi possível ler o certificado. Confira o arquivo e a senha.", 400);
    }

    if (!certificate.cnpj || certificate.cnpj !== normalizeDocument(settings.cnpj)) {
      throw new AppError("O certificado deve conter o mesmo CNPJ da configuração fiscal.", 400);
    }
    const encrypted = {
      certificateEnc: encrypt(file.buffer.toString("base64")),
      certificatePasswordEnc: encrypt(password),
      certificateFileName: file.filename.slice(0, 200),
      certificateExpiresAt: certificate.notAfter,
    };
    if (settings.provider === "NOTAAS") {
      await uploadNotaasCertificate(
        barbershopId,
        file,
        password,
        globalThis.fetch,
        process.env,
        await verifyProject(settings)
      );
    }
    try {
      const saved = await this.repo.saveCertificate(barbershopId, encrypted, {
        cnpj: settings.cnpj,
        provider: settings.provider,
        updatedAt: settings.updatedAt,
      });
      return toSettingsDto(saved);
    } catch (error) {
      if ((error as { code?: string }).code === "P2025") {
        throw new AppError(
          "A configuração fiscal mudou durante o upload. Confira o projeto e envie novamente.",
          409
        );
      }
      throw error;
    }
  }

  async list(barbershopId: string, q: ListInvoicesQuery) {
    const cancelPendingOnly = q.status === "CANCEL_PENDING";
    const settings = await this.repo.getSettings(barbershopId);
    const { records: found, total } = await this.repo.list(barbershopId, {
      statuses: q.status && q.status !== "CANCEL_PENDING" ? STATUS_FROM_FRONT[q.status] : undefined,
      accounting: q.accounting === "true",
      cancelPending: cancelPendingOnly || undefined,
      createdFrom: q.from ? new Date(`${q.from.slice(0, 10)}T00:00:00.000-03:00`) : undefined,
      createdTo: q.to ? new Date(`${q.to.slice(0, 10)}T23:59:59.999-03:00`) : undefined,
      search: q.search || undefined,
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    });
    // Notas assíncronas (Notaas) se atualizam aqui: a tela já consulta a lista enquanto houver "processando".
    const records = q.accounting ? found : await this.syncMany(settings, found);
    const phones = q.accounting
      ? new Map<string, string>()
      : await this.repo.findAppointmentPhones(
          barbershopId,
          records.map((r) => r.appointmentId)
        );
    const summary = await this.repo.summary(barbershopId, startOfMonthBrt());
    return {
      items: records.map((r) =>
        toInvoiceDto(r, {
          customerPhone: r.appointmentId ? (phones.get(r.appointmentId) ?? null) : null,
          environment: settings?.environment,
        })
      ),
      total,
      page: q.page,
      pageSize: q.pageSize,
      summary: {
        issuedMonthCents: toCents(summary.issuedMonthValue),
        issuedMonthCount: summary.issuedMonthCount,
        pendingCount: summary.pendingCount,
        rejectedCount: summary.rejectedCount,
      },
    };
  }

  async get(barbershopId: string, id: string) {
    const invoice = await this.mustFind(barbershopId, id);
    const [settings, phones] = await Promise.all([
      this.repo.getSettings(barbershopId),
      invoice.appointmentId
        ? this.repo.findAppointmentPhones(barbershopId, [invoice.appointmentId])
        : Promise.resolve(new Map<string, string>()),
    ]);
    const [synced] = await this.syncMany(settings, [invoice]);
    const record = synced ?? invoice;
    return toInvoiceDto(record, {
      customerPhone: record.appointmentId ? (phones.get(record.appointmentId) ?? null) : null,
      environment: settings?.environment,
    });
  }

  async issue(
    barbershopId: string,
    input: IssueInvoiceInput,
    idempotencyKey?: string | null,
    expectedIssuer?: Prisma.JsonValue
  ) {
    const key = idempotencyKey?.trim().slice(0, 100) || null;
    const requestHash = createHash("sha256")
      .update(
        JSON.stringify([
          input.appointmentId ?? null,
          input.competence ?? null,
          input.customerName,
          input.customerDocument ?? null,
          input.customerEmail ?? null,
          input.items.map((i) => [
            i.serviceId ?? null,
            i.description,
            i.quantity,
            i.unitAmountCents,
          ]),
        ])
      )
      .digest("hex");
    const replay = (existing: TaxInvoice) => {
      const snapshot = existing.fiscalSnapshot as Record<string, unknown> | null;
      if (snapshot?.requestHash && snapshot.requestHash !== requestHash)
        throw new AppError("Chave de emissão já utilizada com outros dados.", 409);
      return toInvoiceDto(existing);
    };
    if (key) {
      const existing = await this.repo.findByIdempotencyKey(barbershopId, key);
      if (existing) return replay(existing);
    }
    const settings = await this.requireEnabledSettings(barbershopId);
    if (expectedIssuer !== undefined) {
      const issuer = expectedIssuer as Record<string, unknown> | null;
      if (
        !issuer ||
        settings.provider === "SIMULATED" ||
        !settings.autoIssue ||
        issuer.environment !== settings.environment ||
        issuer.cnpj !== settings.cnpj ||
        issuer.projectId !== (settings.projectId ?? null)
      )
        throw new AppError("Emissor alterado desde o pagamento. Revise a emissão automática.", 409);
    }
    this.assertCertificateNotExpired(settings);

    const appointment = input.appointmentId
      ? await this.repo.appointment(barbershopId, input.appointmentId)
      : null;
    if (input.appointmentId && !appointment) throw new AppError("Agendamento não encontrado.", 404);
    const ids = input.items.flatMap((it) => (it.serviceId ? [it.serviceId] : []));
    if (ids.length && !(await this.repo.checkServices(barbershopId, ids)))
      throw new AppError("Serviço inválido para este salão.", 400);
    if (appointment) {
      const linked = appointment.items.flatMap((r) => (r.serviceId ? [r.serviceId] : []));
      if (!linked.length) linked.push(appointment.serviceId);
      if (ids.some((id) => !linked.includes(id)))
        throw new AppError("O serviço não pertence ao atendimento.", 409);
      ids.push(...linked);
    }
    const rules = serviceTaxesSchema.parse(settings.serviceTaxes ?? []);
    const taxes = (ids.length ? ids : [null]).map((id) => {
      const rule = rules.find((r) => r.serviceId === id);
      return {
        serviceCode: rule?.serviceCode || settings.serviceCode,
        municipalServiceCode: rule
          ? (rule.municipalServiceCode ?? null)
          : (settings.municipalServiceCode ?? null),
        issRate: rule?.issRate ?? Number(settings.issRate),
      };
    });
    if (!appointment && ids.length < input.items.length && ids.length)
      throw new AppError("Identifique todos os serviços para aplicar a tributação.", 400);
    if (new Set(taxes.map((t) => JSON.stringify(t))).size !== 1)
      throw new AppError("Serviços com tributação diferente exigem notas separadas.", 400);
    const tax = taxes[0]!;
    const real = settings.provider !== "SIMULATED";
    if (settings.provider === "NOTAAS" && !settings.projectId)
      throw new AppError("Vincule o projeto Notaas no painel administrativo.", 409);
    if (
      real &&
      (!tax.serviceCode ||
        !isValidNationalServiceCode(tax.serviceCode) ||
        (settings.provider === "FOCUS_NFE" && !isFocusServiceCode(tax.serviceCode)) ||
        tax.issRate < 0 ||
        tax.issRate > 5 ||
        (tax.municipalServiceCode && !/^\d{3}$/.test(tax.municipalServiceCode)))
    )
      throw new AppError("Revise a tributação do serviço.", 400);
    if (settings.provider === "FOCUS_NFE")
      this.assertFocusReady(settings, {
        serviceCode: tax.serviceCode,
        recipientDoc: input.customerDocument ?? "",
      });
    if (
      real &&
      input.appointmentId &&
      (await this.repo.activeAppointment(barbershopId, input.appointmentId))
    )
      throw new AppError(
        "Este atendimento já possui uma nota. Consulte ou reemita a existente.",
        409
      );
    const totalCents = input.items.reduce((sum, it) => sum + it.quantity * it.unitAmountCents, 0);
    if (totalCents > 999999999999) throw new AppError("Total acima do limite.", 400);
    if (
      real &&
      appointment &&
      (appointment.status !== "COMPLETED" ||
        appointment.finalPrice === null ||
        Math.round(appointment.finalPrice * 100) !== totalCents)
    )
      throw new AppError("Confira a conclusão e o valor do atendimento.", 409);
    const issCents = Math.round((totalCents * tax.issRate) / 100);
    const description = input.items
      .map((it) => (it.quantity > 1 ? `${it.quantity}x ${it.description}` : it.description))
      .join("; ")
      .slice(0, 1000);

    let invoice: TaxInvoice;
    try {
      invoice = await this.repo.create({
        barbershopId,
        appointmentId: input.appointmentId ?? null,
        operationKey:
          real && input.appointmentId
            ? barbershopId + "-" + input.appointmentId.toLowerCase()
            : null,
        competence: input.competence ?? null,
        fiscalSnapshot: {
          ...tax,
          requestHash,
          provider: settings.provider,
          environment: settings.environment,
          cnpj: settings.cnpj,
          projectId: settings.projectId ?? null,
        },
        recipientName: input.customerName,
        recipientDoc: input.customerDocument ?? null,
        recipientEmail: input.customerEmail ?? null,
        description,
        items: input.items as unknown as Prisma.InputJsonValue,
        serviceValue: totalCents / 100,
        issValue: issCents / 100,
        idempotencyKey: key,
        status: "PROCESSING",
      });
    } catch (err) {
      // Duplo clique simultâneo: a chave única barrou o segundo insert; devolve a nota do primeiro.
      if (key && (err as { code?: string }).code === "P2002") {
        const existing = await this.repo.findByIdempotencyKey(barbershopId, key);
        if (existing) return replay(existing);
      }
      if ((err as { code?: string }).code === "P2002")
        throw new AppError("Já existe nota para este atendimento.", 409);
      throw err;
    }
    return toInvoiceDto(real ? invoice : await this.runIssue(settings, invoice));
  }

  /** Reprocessa a emissão de uma nota que falhou, foi rejeitada ou ficou pendente. */
  async reissue(barbershopId: string, id: string) {
    const invoice = await this.mustFind(barbershopId, id);
    if (!["ERROR", "REJECTED", "PENDING", "PROCESSING"].includes(invoice.status)) {
      throw new AppError("Só é possível reemitir notas com erro, rejeitadas ou pendentes.", 400);
    }
    const settings = await this.requireEnabledSettings(barbershopId);

    const snapshot = invoice.fiscalSnapshot as Record<string, unknown> | null;
    if (settings.provider === "NOTAAS" && !settings.projectId)
      throw new AppError("Projeto fiscal não vinculado.", 409);
    if (
      snapshot &&
      (snapshot.provider !== settings.provider ||
        snapshot.environment !== settings.environment ||
        snapshot.cnpj !== settings.cnpj)
    )
      throw new AppError("Provedor da nota foi alterado.", 409);
    if (
      snapshot &&
      settings.provider === "NOTAAS" &&
      invoice.status === "PROCESSING" &&
      !invoice.externalId
    )
      return toInvoiceDto(invoice);
    const legacy =
      !snapshot && settings.provider === "NOTAAS"
        ? {
            fiscalSnapshot: {
              provider: "NOTAAS",
              cnpj: settings.cnpj,
              environment: settings.environment,
              projectId: settings.projectId,
              serviceCode: settings.serviceCode,
              municipalServiceCode: settings.municipalServiceCode,
              issRate: Number(settings.issRate),
            },
          }
        : {};
    if (isRealProviderInvoice(invoice)) {
      if (this.kindFor(invoice, settings) !== settings.provider)
        throw new AppError("Selecione o provedor original.", 409);
      // Ainda na fila do provedor: reemitir criaria uma segunda nota. Só consulta o andamento
      // (sincronizar não emite, então não exige certificado válido).
      if (invoice.status === "PROCESSING")
        return toInvoiceDto(await this.syncInvoice(settings, invoice));
      if (settings.provider === "FOCUS_NFE")
        this.assertFocusReady(settings, {
          serviceCode: String(snapshot?.serviceCode ?? settings.serviceCode ?? ""),
          recipientDoc: invoice.recipientDoc ?? "",
        });
      this.assertCertificateNotExpired(settings);
      // O provedor já concluiu essa tentativa com falha: a nova emissão precisa de uma nova chave de idempotência.
      const next = await this.repo.update(
        invoice.id,
        {
          status: "PROCESSING",
          errorMessage: null,
          externalId: null,
          providerAttempt: { increment: 1 },
          ...legacy,
        },
        { status: invoice.status, providerAttempt: invoice.providerAttempt }
      );
      return toInvoiceDto(next);
    }

    // Sem identificador do provedor (ex.: falha de rede no envio): repete a MESMA tentativa — o provedor
    // reconhece a chave de idempotência e não duplica a nota.
    if (settings.provider === "FOCUS_NFE")
      this.assertFocusReady(settings, {
        serviceCode: String(snapshot?.serviceCode ?? settings.serviceCode ?? ""),
        recipientDoc: invoice.recipientDoc ?? "",
      });
    this.assertCertificateNotExpired(settings);
    const updated = await this.repo.update(
      invoice.id,
      {
        status: "PROCESSING",
        errorMessage: null,
        ...legacy,
      },
      { status: invoice.status, providerAttempt: invoice.providerAttempt }
    );
    // Provedor real volta para a fila assíncrona (trigger do banco); o simulado emite aqui.
    return toInvoiceDto(
      settings.provider === "SIMULATED" ? await this.runIssue(settings, updated) : updated
    );
  }

  /**
   * Reenvio da nota ao cliente: e-mail (PDF anexado) ou WhatsApp (PDF como documento).
   *
   * Regras: só nota emitida; destinatário opcional (sem ele usa o e-mail/telefone do
   * cliente da nota); limite de `RESEND_LIMIT_PER_CHANNEL` por canal a cada 24 h (429);
   * nota simulada é marcada como "sem valor fiscal" no PDF, no assunto e na legenda;
   * nota real usa apenas o PDF oficial (sem ele → 422). Loga só id + canal + resultado.
   */
  async resend(barbershopId: string, id: string, channel: "EMAIL" | "WHATSAPP", to?: string) {
    const invoice = await this.mustFind(barbershopId, id);
    if (invoice.status !== "AUTHORIZED") {
      throw new AppError(
        `Só notas emitidas podem ser reenviadas. Esta nota está ${STATUS_PT[invoice.status]}.`,
        409
      );
    }

    // Tudo preparado (destinatário, PDF, instância) ANTES de consumir a vaga do limite.
    const prepared = await this.prepareResend(barbershopId, invoice, channel, to);

    const granted = await this.repo.reserveResend(barbershopId, id, channel);
    if (!granted) {
      throw new AppError(
        `Limite de reenvios atingido (${RESEND_LIMIT_PER_CHANNEL} por canal a cada 24 h). Tente novamente mais tarde.`,
        429
      );
    }

    const outcome = await this.dispatchResend({ invoice, channel, ...prepared });
    log.info(
      { invoiceId: id, channel, result: outcome.ok ? "sent" : "failed" },
      "Reenvio de nota fiscal"
    );
    if (!outcome.ok) {
      if (
        outcome.errorCode === "CHANNEL_NOT_CONFIGURED" ||
        outcome.errorCode === "OUTBOUND_PAUSED"
      ) {
        throw new AppError(
          "O envio por WhatsApp está indisponível no momento. Tente novamente mais tarde.",
          503
        );
      }
      throw new AppError(
        channel === "EMAIL"
          ? "Não foi possível enviar o e-mail agora. Tente novamente em instantes."
          : "Não foi possível enviar a nota por WhatsApp agora. Tente novamente em instantes.",
        502
      );
    }
    return { channel, to: prepared.recipient };
  }

  /**
   * Envio automático disparado pelo worker fiscal.
   *
   * NÃO chama `reserveResend` (o limite de 24 h é só do reenvio manual) e é
   * deduplicado pelo estado persistido em `autoDelivery`: mensagem já `SENT`
   * nunca sai de novo numa nova tentativa. Sucesso grava `SENT`; falha propaga
   * para o worker reagendar (tentativas espaçadas em horas).
   */
  async autoResend(barbershopId: string, id: string, channel: "EMAIL" | "WHATSAPP") {
    const invoice = await this.mustFind(barbershopId, id);
    const status = readAutoStatus(invoice, channel);
    if (status === "SENT") {
      log.info({ invoiceId: id, channel }, "Envio automático já confirmado: sem novo envio");
      return { channel, sent: false };
    }
    if (invoice.status !== "AUTHORIZED") {
      // Nota saiu de circulação com o envio pendente: limpa o estado para a tela.
      if (status === "PENDING")
        await this.repo.update(invoice.id, {
          autoDelivery: withAutoStatus(invoice, channel, null) as Prisma.InputJsonObject,
        });
      return { channel, sent: false };
    }
    const prepared = await this.prepareResend(barbershopId, invoice, channel);
    const outcome = await this.dispatchResend({ invoice, channel, ...prepared });
    log.info(
      { invoiceId: id, channel, result: outcome.ok ? "sent" : "failed" },
      "Envio automático de nota fiscal"
    );
    if (!outcome.ok) {
      // Falha tratada como transitória: o worker tenta de novo (em horas) até a 5ª.
      throw new AppError(
        channel === "EMAIL"
          ? "Não foi possível enviar o e-mail agora."
          : "Não foi possível enviar a nota por WhatsApp agora.",
        502
      );
    }
    await this.repo.update(invoice.id, {
      autoDelivery: withAutoStatus(invoice, channel, "SENT") as Prisma.InputJsonObject,
    });
    return { channel, sent: true, to: prepared.recipient };
  }

  /**
   * Cópia completa para o WhatsApp do dono: PDF com todos os dados na legenda e,
   * em nota real, o XML. Cada arquivo é marcado como SENT para não repetir.
   */
  async sendOwnerCopy(barbershopId: string, id: string) {
    const invoice = await this.mustFind(barbershopId, id);
    if (invoice.status !== "AUTHORIZED") return;
    const pdfSent = readAutoStatus(invoice, "OWNER_WHATSAPP") === "SENT";
    const needsXml =
      isRealProviderInvoice(invoice) && readAutoStatus(invoice, "OWNER_XML") !== "SENT";
    if (pdfSent && !needsXml) return;

    const phone = normalizeBrazilPhone((await this.repo.findOwnerPhone(barbershopId)) ?? "");
    if (!phone) throw new AppError("WhatsApp do dono não cadastrado.", 400);
    const instanceName = await this.channels.requireWhatsAppInstance(barbershopId);
    const fileBase = `nfse-${invoice.number ?? invoice.id}`;
    let autoDelivery = invoice.autoDelivery;
    const send = async (
      channel: AutoChannel,
      file: Buffer,
      fileName: string,
      caption: string,
      mimeType?: string
    ) => {
      const result = await this.channels.sendWhatsApp({
        instanceName,
        phone,
        pdf: file,
        fileName,
        caption,
        mimeType,
      });
      if (!result.ok) throw new AppError("Não foi possível enviar a cópia ao dono.", 502);
      autoDelivery = withAutoStatus({ autoDelivery }, channel, "SENT") as Prisma.JsonObject;
      await this.repo.update(invoice.id, {
        autoDelivery: autoDelivery as Prisma.InputJsonObject,
      });
    };

    if (!pdfSent) {
      const simulated =
        !isRealProviderInvoice(invoice) ||
        (invoice.fiscalSnapshot as { environment?: string } | null)?.environment === "HOMOLOGATION";
      const phones = await this.repo.findAppointmentPhones(barbershopId, [invoice.appointmentId]);
      const caption = ownerCaption(
        invoice,
        simulated,
        await this.repo.getShopName(barbershopId),
        (invoice.appointmentId && phones.get(invoice.appointmentId)) || null
      );
      const pdf = await this.resendPdf(barbershopId, invoice);
      await send("OWNER_WHATSAPP", pdf, `${fileBase}.pdf`, caption);
    }
    if (needsXml) {
      const xml = await this.getXml(barbershopId, id);
      await send(
        "OWNER_XML",
        Buffer.from(xml, "utf-8"),
        `${fileBase}.xml`,
        "XML da nota fiscal.",
        "application/xml"
      );
    }
  }

  async cancel(barbershopId: string, id: string, reason: string) {
    const invoice = await this.mustFind(barbershopId, id);
    if (invoice.status === "CANCELED") throw new AppError("Nota já cancelada.", 400);
    if (invoice.status !== "AUTHORIZED") {
      throw new AppError("Só é possível cancelar notas autorizadas.", 400);
    }
    if (invoice.cancelRequestedAt) {
      throw new AppError(
        "O cancelamento desta nota já foi solicitado e aguarda a decisão do município.",
        400
      );
    }
    const settings = await this.requireEnabledSettings(barbershopId);
    const provider = this.providerFactory(this.kindFor(invoice, settings));
    const result = await provider.cancel(
      this.providerSettings(settings, 0),
      { id: invoice.id, externalId: invoice.externalId, number: invoice.number },
      reason
    );
    if (result.pending) {
      // O município decide depois; até lá a nota continua válida.
      const requested = await this.repo.update(invoice.id, {
        cancelRequestedAt: new Date(),
        cancelReason: reason,
        errorMessage: null,
      });
      return toInvoiceDto(requested, { environment: settings.environment });
    }
    if (!result.canceled) {
      throw new AppError(result.errorMessage || "O provedor recusou o cancelamento.", 422);
    }
    const updated = await this.repo.update(invoice.id, {
      status: "CANCELED",
      canceledAt: new Date(),
      cancelReason: reason,
    });
    return toInvoiceDto(updated, { environment: settings.environment });
  }

  async getXml(
    barbershopId: string,
    id: string,
    type: "emission" | "cancel" = "emission"
  ): Promise<string> {
    const invoice = await this.mustFind(barbershopId, id);
    if (type === "cancel") {
      if (invoice.status !== "CANCELED" || !isRealProviderInvoice(invoice)) {
        throw new AppError("XML de cancelamento indisponível para esta nota.", 404);
      }
      if (invoice.cancellationXmlContent) return invoice.cancellationXmlContent;
      const settings = await this.repo.getSettings(barbershopId);
      const provider = settings ? this.providerFactory(this.kindFor(invoice, settings)) : null;
      if (!settings || !provider?.fetchXml)
        throw new AppError("XML de cancelamento indisponível.", 404);
      const xml = await provider.fetchXml(this.providerSettings(settings, 0), {
        externalId: invoice.externalId,
        type,
      });
      await this.repo.update(invoice.id, { cancellationXmlContent: xml });
      return xml;
    }
    if (invoice.xmlContent) return invoice.xmlContent;
    // XML oficial ainda não guardado (o provedor pode demorar a publicá-lo): busca sob demanda.
    if (
      isRealProviderInvoice(invoice) &&
      invoice.protocol &&
      ["AUTHORIZED", "CANCELED"].includes(invoice.status)
    ) {
      const settings = await this.repo.getSettings(barbershopId);
      const provider = settings ? this.providerFactory(this.kindFor(invoice, settings)) : null;
      if (settings && provider?.fetchXml) {
        const xml = await provider.fetchXml(this.providerSettings(settings, 0), {
          externalId: invoice.externalId,
        });
        await this.repo.update(invoice.id, { xmlContent: xml });
        return xml;
      }
    }
    throw new AppError("XML indisponível para esta nota.", 404);
  }

  async getPdf(
    barbershopId: string,
    id: string
  ): Promise<{ redirectUrl?: string; buffer?: Buffer }> {
    const invoice = await this.mustFind(barbershopId, id);
    if (invoice.pdfUrl) return { redirectUrl: invoice.pdfUrl };
    if (invoice.status !== "AUTHORIZED" && invoice.status !== "CANCELED") {
      throw new AppError("PDF indisponível: a nota ainda não foi autorizada.", 404);
    }
    if (isRealProviderInvoice(invoice)) {
      // Nota real: só o PDF oficial (DANFSe). O auxiliar genérico NUNCA é usado aqui —
      // sem o protocolo da prefeitura o PDF oficial ainda não existe.
      if (!invoice.protocol) {
        throw new AppError(
          "O PDF oficial desta nota ainda não está disponível. Tente novamente em alguns minutos.",
          409
        );
      }
      const settings = await this.repo.getSettings(barbershopId);
      const provider = settings ? this.providerFactory(this.kindFor(invoice, settings)) : null;
      if (!settings || !provider?.fetchPdf) {
        throw new AppError(
          "Configure o provedor fiscal para baixar o PDF oficial desta nota.",
          400
        );
      }
      const buffer = await provider.fetchPdf(this.providerSettings(settings, 0), {
        externalId: invoice.externalId,
      });
      return { buffer };
    }
    // Nota simulada: auxiliar gerado pelo sistema (marcado como sem valor fiscal).
    const lines = [
      `NFS-e ${invoice.number ?? ""}${invoice.status === "CANCELED" ? " (CANCELADA)" : ""}`,
      `Protocolo: ${invoice.protocol ?? "-"}`,
      `Emitida em: ${invoice.issuedAt?.toISOString() ?? "-"}`,
      `Tomador: ${invoice.recipientName} (${invoice.recipientDoc ?? "consumidor final"})`,
      `Servico: ${invoice.description}`,
      `Valor: R$ ${Number(invoice.serviceValue).toFixed(2)}  ISS: R$ ${Number(invoice.issValue).toFixed(2)}`,
      "Documento auxiliar gerado pelo sistema (sem valor fiscal se o provedor for simulado).",
    ];
    return { buffer: buildSimplePdf(lines) };
  }

  // ───────────────────────── internos ─────────────────────────

  private async mustFind(barbershopId: string, id: string) {
    const invoice = await this.repo.findById(barbershopId, id);
    if (!invoice) throw new AppError("Nota fiscal não encontrada.", 404);
    return invoice;
  }

  /** Destinatário do reenvio: o informado no corpo ou o padrão do cliente da nota (validado). */
  private async resendRecipient(
    invoice: TaxInvoice,
    channel: "EMAIL" | "WHATSAPP",
    to?: string
  ): Promise<string> {
    let value = to?.trim() || "";
    if (!value && channel === "EMAIL") value = invoice.recipientEmail?.trim() || "";
    if (!value && channel === "WHATSAPP" && invoice.appointmentId) {
      const phones = await this.repo.findAppointmentPhones(invoice.barbershopId, [
        invoice.appointmentId,
      ]);
      value = phones.get(invoice.appointmentId) || "";
    }
    if (!value) {
      throw new AppError(
        channel === "EMAIL"
          ? "Informe o e-mail do destinatário: esta nota não tem e-mail do cliente."
          : "Informe o telefone do destinatário (DDD + número): esta nota não tem telefone do cliente.",
        400
      );
    }
    if (channel === "EMAIL") {
      const email = value.toLowerCase();
      if (!z.string().email().safeParse(email).success) {
        throw new AppError("E-mail inválido.", 400);
      }
      return email;
    }
    const phone = normalizeBrazilPhone(value);
    if (!phone) throw new AppError("Telefone inválido (informe DDD + número).", 400);
    return phone;
  }

  /**
   * Preparação comum do envio (manual e automático): destinatário validado, PDF
   * (nota simulada usa o auxiliar marcado; real exige o oficial), instância aberta
   * do WhatsApp e nome do salão para a legenda. Nada aqui consome a vaga do limite.
   */
  private async prepareResend(
    barbershopId: string,
    invoice: TaxInvoice,
    channel: "EMAIL" | "WHATSAPP",
    to?: string
  ) {
    const recipient = await this.resendRecipient(invoice, channel, to);
    // PDF antes de qualquer chamada ao provedor de envio.
    const pdf = await this.resendPdf(barbershopId, invoice);
    const simulated =
      !isRealProviderInvoice(invoice) ||
      (invoice.fiscalSnapshot as { environment?: string } | null)?.environment === "HOMOLOGATION";
    const fileName = `nfse-${invoice.number ?? invoice.id}.pdf`;
    // Instância aberta do salão: 409 WHATSAPP_NOT_CONNECTED.
    const instanceName =
      channel === "WHATSAPP" ? await this.channels.requireWhatsAppInstance(barbershopId) : null;
    const salonName = await this.repo.getShopName(barbershopId);
    return { recipient, pdf, simulated, fileName, instanceName, salonName };
  }

  /**
   * PDF anexado no reenvio. Nota simulada: auxiliar gerado pelo sistema com a marca
   * visível de "sem valor fiscal". Nota real: só o PDF oficial (DANFSe) — o auxiliar
   * genérico nunca é usado; sem ele → 422 com mensagem clara.
   */
  private async resendPdf(barbershopId: string, invoice: TaxInvoice): Promise<Buffer> {
    if (!isRealProviderInvoice(invoice)) {
      return buildSimplePdf([
        "*** NFS-e SIMULADA - SEM VALOR FISCAL ***",
        `Emitente: ${(await this.repo.getShopName(barbershopId)) ?? "-"}`,
        `CNPJ: ${(invoice.fiscalSnapshot as { cnpj?: string } | null)?.cnpj ?? "-"}`,
        `Número: ${invoice.number ?? "-"}`,
        `Emitida em: ${invoice.issuedAt?.toISOString() ?? "-"}`,
        `Tomador: ${invoice.recipientName} (${invoice.recipientDoc ?? "consumidor final"})`,
        `Serviço: ${invoice.description}`,
        `Valor: R$ ${Number(invoice.serviceValue).toFixed(2)}  ISS: R$ ${Number(invoice.issValue).toFixed(2)}`,
        "Documento auxiliar gerado pelo Agenda Já em modo de teste.",
      ]);
    }

    const attempts: Array<() => Promise<Buffer>> = [];
    if (invoice.pdfUrl) attempts.push(() => this.channels.fetchPdf(invoice.pdfUrl!));
    const settings = await this.repo.getSettings(barbershopId);
    const kind = settings ? this.kindFor(invoice, settings) : null;
    // Notaas só tenta o PDF oficial com protocolo da prefeitura; a Focus não devolve
    // protocolo na autorização, então ela pode ser consultada pelo `ref`.
    if (invoice.protocol || kind === "FOCUS_NFE") {
      attempts.push(async () => {
        if (!settings || !kind) throw new Error("provedor sem configuração");
        const provider = this.providerFactory(kind);
        if (!provider.fetchPdf) throw new Error("provedor sem PDF");
        return provider.fetchPdf(this.providerSettings(settings, 0), {
          externalId: invoice.externalId,
        });
      });
    }
    for (const attempt of attempts) {
      try {
        const buffer = await attempt();
        if (isPdfBuffer(buffer)) return buffer;
      } catch {
        // Log só com o id da nota (sem URL/token/stack do provedor).
        log.warn({ invoiceId: invoice.id }, "Falha ao obter o PDF oficial para reenvio");
      }
    }
    throw new AppError(
      "O PDF oficial da nota ainda não está disponível para reenvio. Tente novamente mais tarde.",
      422
    );
  }

  /** Dispara o envio no canal; falha inesperada do provedor vira `ok: false` (sem vazar detalhes). */
  private async dispatchResend(params: {
    invoice: TaxInvoice;
    channel: "EMAIL" | "WHATSAPP";
    recipient: string;
    pdf: Buffer;
    simulated: boolean;
    fileName: string;
    instanceName: string | null;
    salonName: string | null;
  }): Promise<{ ok: boolean; errorCode?: string }> {
    const { invoice, channel, recipient, pdf, simulated, fileName, instanceName, salonName } =
      params;
    try {
      if (channel === "EMAIL") {
        const sent = await this.channels.sendEmail(
          buildResendEmail(invoice, recipient, pdf, simulated, fileName)
        );
        return { ok: sent.ok };
      }
      return await this.channels.sendWhatsApp({
        instanceName: instanceName ?? "",
        phone: recipient,
        pdf,
        caption: resendCaption(invoice, simulated, salonName),
        fileName,
      });
    } catch (err) {
      // Mensagem de negócio já amigável (ex.: WhatsApp não conectado) segue para o cliente.
      if (err instanceof AppError) throw err;
      log.warn(
        { invoiceId: invoice.id, channel },
        "Reenvio de nota fiscal: falha inesperada no provedor de envio"
      );
      return { ok: false };
    }
  }

  /**
   * Certificados enviados antes de existir `certificateExpiresAt`: calcula a validade na
   * primeira leitura e grava. Se não der para ler, devolve como está (DTO com `null`)
   * sem quebrar a tela.
   */
  private async withCertificateExpiry(
    barbershopId: string,
    settings: TaxInvoiceSettings | null
  ): Promise<TaxInvoiceSettings | null> {
    if (!settings?.certificateEnc || settings.certificateExpiresAt) return settings;
    let buffer: Buffer;
    try {
      buffer = Buffer.from(decrypt(settings.certificateEnc), "base64");
    } catch {
      return settings;
    }
    const password = settings.certificatePasswordEnc
      ? decrypt(settings.certificatePasswordEnc)
      : "";
    const expiresAt = readCertificateExpiry(buffer, password);
    if (!expiresAt) return settings;
    try {
      return await this.repo.setCertificateExpiresAt(barbershopId, expiresAt);
    } catch {
      // Falha ao persistir não pode impedir a leitura: devolve a data em memória.
      return { ...settings, certificateExpiresAt: expiresAt };
    }
  }

  private async requireEnabledSettings(barbershopId: string) {
    const settings = await this.repo.getSettings(barbershopId);
    if (!settings) throw new AppError("Configure os dados fiscais antes de emitir notas.", 400);
    if (!settings.enabled)
      throw new AppError("A emissão de notas está desativada na configuração fiscal.", 400);
    if (settings.provider === "NOTAAS") {
      if (!settings.notaasApiKeyEnc) {
        throw new AppError(
          "Informe a chave da API da Notaas na configuração fiscal antes de emitir notas.",
          400
        );
      }
      if (!isValidCnpj(settings.cnpj))
        throw new AppError("A Notaas exige CNPJ do prestador (14 caracteres).", 400);
    }
    if (settings.provider === "FOCUS_NFE") {
      const pending = pendingFocusRequirements(focusRequirementsFor(settings));
      if (pending.length) {
        throw new AppError(
          "Complete a configuração fiscal da Focus NFe: " + pending.map((r) => r.label).join("; "),
          400,
          { pendingRequirements: pending }
        );
      }
    }
    return settings;
  }

  /**
   * Pendências da Focus no contexto de emissão. Só PENDING bloqueia: o que não dá
   * para verificar (cadastro/habilitação) é exposto como NOT_VERIFIED/DECLARED.
   */
  private assertFocusReady(settings: TaxInvoiceSettings, context: FocusEmissionContext): void {
    const requirements = focusRequirementsFor(settings, context);
    const pending = pendingFocusRequirements(requirements);
    if (pending.length === 0) return;
    throw new AppError(
      "Pendências para emitir pela Focus NFe: " + pending.map((r) => r.label).join("; "),
      400,
      { pendingRequirements: pending }
    );
  }

  private providerReady(settings: TaxInvoiceSettings, kind: ProviderKind): boolean {
    if (kind === "NOTAAS") return Boolean(settings.notaasApiKeyEnc);
    if (kind === "FOCUS_NFE") return Boolean(settings.focusNfeApiTokenEnc);
    return true;
  }

  /**
   * Bloqueia a emissão pela Notaas quando o certificado local está vencido. Vale só se
   * `certificateExpiresAt` existir (sem data lida não há como afirmar vencimento) e só para
   * emissão — cancelar e sincronizar continuam liberados. O `.pfx` guardado aqui é informativo:
   * o certificado que vale é o enviado ao painel da Notaas.
   */
  private assertCertificateNotExpired(settings: TaxInvoiceSettings): void {
    if (settings.provider !== "NOTAAS") return;
    const expiresAt = settings.certificateExpiresAt;
    if (!expiresAt || expiresAt.getTime() > Date.now()) return;
    throw new AppError(
      "O certificado digital A1 está vencido desde " +
        `${expiresAt.toLocaleDateString("pt-BR")}. Renove o certificado no painel da Notaas ` +
        "e atualize-o aqui na configuração fiscal antes de emitir notas.",
      400
    );
  }

  private providerSettings(s: TaxInvoiceSettings, sequenceNumber: number): ProviderSettings {
    return {
      cnpj: s.cnpj,
      legalName: s.legalName,
      municipalRegistration: s.municipalRegistration,
      serviceCode: s.serviceCode,
      municipalServiceCode: s.municipalServiceCode,
      issRate: Number(s.issRate),
      environment: s.environment,
      sequenceNumber,
      certificatePfxBase64: s.certificateEnc ? decrypt(s.certificateEnc) : null,
      certificatePassword: s.certificatePasswordEnc ? decrypt(s.certificatePasswordEnc) : null,
      notaasApiKey: s.notaasApiKeyEnc ? decrypt(s.notaasApiKeyEnc) : null,
      focusNfeApiToken: s.focusNfeApiTokenEnc ? decrypt(s.focusNfeApiTokenEnc) : null,
      municipalityCode: s.municipalityCode,
      focusNfeSerie: s.focusNfeSerie,
      focusNfeSimplesNacionalOption: s.focusNfeSimplesNacionalOption,
      focusNfeRegimeEspecialTributacao: s.focusNfeRegimeEspecialTributacao,
      focusNfeTributacaoIss: s.focusNfeTributacaoIss,
    };
  }

  /** Quem atende uma nota já emitida é quem a emitiu, não o provedor escolhido hoje na configuração. */
  private kindFor(invoice: TaxInvoice, settings: TaxInvoiceSettings): ProviderKind {
    const snapshot = invoice.fiscalSnapshot as { provider?: unknown } | null;
    if (snapshot?.provider === "FOCUS_NFE") return "FOCUS_NFE";
    if (snapshot?.provider === "NOTAAS") return "NOTAAS";
    if (!invoice.externalId) return settings.provider;
    // Notas antigas (antes do snapshot): provedor real era a Notaas.
    return isRealProviderInvoice(invoice) ? "NOTAAS" : "SIMULATED";
  }

  private needsSync(i: TaxInvoice): boolean {
    if (!isRealProviderInvoice(i)) return false;
    return i.status === "PROCESSING" || (i.status === "AUTHORIZED" && Boolean(i.cancelRequestedAt));
  }

  private async syncMany(
    settings: TaxInvoiceSettings | null,
    records: TaxInvoice[]
  ): Promise<TaxInvoice[]> {
    const pending = records.filter((r) => this.needsSync(r)).slice(0, MAX_SYNC_PER_LIST);
    if (!settings || pending.length === 0) return records;
    const updated = new Map(
      await Promise.all(
        pending.map(async (r) => [r.id, await this.syncInvoice(settings, r)] as const)
      )
    );
    return records.map((r) => updated.get(r.id) ?? r);
  }

  /** Consulta o provedor e aplica o andamento. Falha transitória mantém a nota como está (tenta no próximo ciclo). */
  private async syncInvoice(
    settings: TaxInvoiceSettings,
    invoice: TaxInvoice
  ): Promise<TaxInvoice> {
    if (!isRealProviderInvoice(invoice) || !this.needsSync(invoice)) return invoice;
    const kind = this.kindFor(invoice, settings);
    const provider = this.providerFactory(kind);
    if (!provider.getStatus || !this.providerReady(settings, kind)) return invoice;
    try {
      const remote = await provider.getStatus(this.providerSettings(settings, 0), {
        externalId: invoice.externalId,
      });
      return await this.applyRemoteStatus(settings, provider, invoice, remote);
    } catch (err) {
      log.warn({ err, invoiceId: invoice.id }, "Falha ao sincronizar nota fiscal com o provedor");
      return invoice;
    }
  }

  /**
   * Webhook do provedor: o corpo só diz QUAL nota mudou. O status vem de uma consulta
   * autenticada ao provedor (mesmo caminho da listagem), então um webhook forjado ou
   * fora de ordem não consegue gravar estado — no máximo antecipa uma consulta.
   * Falha do provedor propaga (o controller responde 5xx e o provedor reenvia).
   */
  async syncFromWebhook(ref: InvoiceWebhookRef): Promise<InvoiceWebhookOutcome> {
    let invoice = ref.externalId ? await this.repo.findByExternalId(ref.externalId) : null;
    if (!invoice && ref.reference && UUID_RE.test(ref.reference)) {
      invoice = await this.repo.findAnyById(ref.reference);
    }
    if (!invoice) return "ignored";
    return this.refreshFromProvider(invoice);
  }

  /**
   * Rede de segurança do webhook (webhook perdido, chegou antes do `externalId` ser gravado,
   * app fora do ar): varre notas pendentes de todos os tenants e sincroniza cada uma.
   */
  async reconcilePending(
    now = new Date()
  ): Promise<{ checked: number; updated: number; failed: number }> {
    const candidates = await this.repo.findSyncCandidates(
      new Date(now.getTime() - RECONCILE_MIN_AGE_MS),
      RECONCILE_BATCH,
      this.reconcileAfterId
    );
    this.reconcileAfterId =
      candidates.length === RECONCILE_BATCH ? candidates.at(-1)?.id : undefined;
    let updated = 0;
    let failed = 0;
    for (const invoice of candidates) {
      try {
        if ((await this.refreshFromProvider(invoice)) === "updated") updated += 1;
      } catch (err) {
        failed += 1;
        log.warn({ err, invoiceId: invoice.id }, "Falha ao reconciliar nota fiscal com o provedor");
      }
    }
    return { checked: candidates.length, updated, failed };
  }

  /** Consulta o provedor, aplica o andamento e avisa a tela quando algo mudou. Propaga falhas. */
  private async refreshFromProvider(invoice: TaxInvoice): Promise<InvoiceWebhookOutcome> {
    if (!isRealProviderInvoice(invoice) || !this.needsSync(invoice)) return "unchanged";
    const settings = await this.repo.getSettings(invoice.barbershopId);
    if (!settings) return "unchanged";
    const kind = this.kindFor(invoice, settings);
    if (!this.providerReady(settings, kind)) return "unchanged";
    const provider = this.providerFactory(kind);
    if (!provider.getStatus) return "unchanged";
    const remote = await provider.getStatus(this.providerSettings(settings, 0), {
      externalId: invoice.externalId,
    });
    const next = await this.applyRemoteStatus(settings, provider, invoice, remote);
    if (next === invoice) return "unchanged";
    publishRealtime(invoice.barbershopId, "invoices:changed");
    return "updated";
  }

  private async applyRemoteStatus(
    settings: TaxInvoiceSettings,
    provider: InvoiceProvider,
    invoice: TaxInvoice & { externalId: string },
    remote: ProviderStatusResult
  ): Promise<TaxInvoice> {
    const waitingIssue = invoice.status === "PROCESSING";

    if (remote.status === "CANCELED") {
      return this.repo.update(invoice.id, {
        status: "CANCELED",
        // Data da decisão quando o provedor a devolve; senão, o momento do sync.
        canceledAt: remote.canceledAt ?? new Date(),
        cancelRequestedAt: null,
        number: invoice.number ?? remote.number ?? null,
        pdfUrl: remote.pdfUrl ?? invoice.pdfUrl ?? null,
        // Aviso de análise (se havia) não vale mais: a nota está cancelada.
        errorMessage: null,
      });
    }

    if (remote.status === "AUTHORIZED") {
      if (waitingIssue) {
        let xmlContent = invoice.xmlContent;
        if (!xmlContent && remote.protocol && provider.fetchXml) {
          // Best-effort: se o XML ainda não estiver publicado, getXml busca sob demanda depois.
          xmlContent = await provider
            .fetchXml(this.providerSettings(settings, 0), { externalId: invoice.externalId })
            .catch(() => null);
        }
        return this.repo.update(invoice.id, {
          status: "AUTHORIZED",
          number: remote.number ?? null,
          protocol: remote.protocol ?? null,
          xmlContent: xmlContent ?? null,
          pdfUrl: remote.pdfUrl ?? invoice.pdfUrl ?? null,
          issuedAt: remote.issuedAt ?? new Date(),
          errorMessage: null,
        });
      }
      if (remote.cancelRejected) {
        return this.repo.update(invoice.id, {
          cancelRequestedAt: null,
          cancelReason: null,
          errorMessage: "O município indeferiu o cancelamento. A nota continua válida.",
        });
      }
      // Estágio do cancelamento: registra/limpa o aviso de análise enquanto a decisão não chega.
      if (invoice.cancelRequestedAt && remote.cancelStage) {
        if (remote.cancelStage === "ANALYSIS") {
          if (invoice.errorMessage !== CANCEL_ANALYSIS_NOTICE) {
            return this.repo.update(invoice.id, { errorMessage: CANCEL_ANALYSIS_NOTICE });
          }
        } else if (invoice.errorMessage === CANCEL_ANALYSIS_NOTICE) {
          return this.repo.update(invoice.id, { errorMessage: null });
        }
      }
      return invoice;
    }

    // Falha/rejeição só vale para nota ainda em emissão; nota já autorizada nunca regride.
    if (waitingIssue && (remote.status === "REJECTED" || remote.status === "ERROR")) {
      return this.repo.update(invoice.id, {
        status: remote.status,
        errorMessage: (remote.errorMessage ?? "Falha ao emitir a nota.").slice(0, 1000),
      });
    }
    // Aviso do provedor enquanto processa (ex.: emitida sem número) fica visível na nota;
    // quando o número chegar, a atualização para AUTHORIZED limpa o `errorMessage`.
    if (waitingIssue && remote.status === "PROCESSING" && remote.errorMessage) {
      const message = remote.errorMessage.slice(0, 1000);
      if (invoice.errorMessage !== message) {
        return this.repo.update(invoice.id, { errorMessage: message });
      }
    }
    return invoice;
  }

  async processIssue(shop: string, id: string, attempt: number) {
    const invoice = await this.mustFind(shop, id);
    if (
      invoice.status !== "PROCESSING" ||
      invoice.externalId ||
      invoice.providerAttempt !== attempt
    )
      return;
    const s = await this.requireEnabledSettings(shop);
    const kind = this.kindFor(invoice, s);
    this.assertCertificateNotExpired(s);
    const snap = invoice.fiscalSnapshot as Record<string, unknown> | null;
    if (
      !snap ||
      snap.provider !== kind ||
      s.provider !== kind ||
      s.cnpj !== snap.cnpj ||
      s.environment !== snap.environment ||
      (kind === "NOTAAS" && (!s.projectId || s.projectId !== snap.projectId))
    )
      throw new AppError("Vínculo fiscal divergente. Confira o provedor e os dados fiscais.", 409);
    if (kind === "FOCUS_NFE")
      this.assertFocusReady(s, {
        serviceCode: String(snap.serviceCode ?? s.serviceCode ?? ""),
        recipientDoc: invoice.recipientDoc ?? "",
      });
    if (kind === "NOTAAS") await verifyProject(s);
    return this.runIssue(s, invoice);
  }

  private async runIssue(settings: TaxInvoiceSettings, invoice: TaxInvoice): Promise<TaxInvoice> {
    const provider = this.providerFactory(settings.provider);
    // O simulado usa a numeração sequencial local. A Focus usa a mesma reserva para o
    // número da DPS (persistido por tentativa); na Notaas o número oficial vem do município.
    const sequence =
      settings.provider === "SIMULATED" ? await this.repo.reserveNumber(settings.barbershopId) : 0;
    try {
      const cfg = this.providerSettings(settings, sequence);
      const snapshot = invoice.fiscalSnapshot as Record<string, unknown> | null;
      if (snapshot) {
        cfg.serviceCode = String(snapshot.serviceCode || "");
        cfg.municipalServiceCode = String(snapshot.municipalServiceCode || "") || null;
        cfg.issRate = Number(snapshot.issRate);
      }
      const dps =
        settings.provider === "FOCUS_NFE"
          ? await this.reserveFocusDps(settings, invoice)
          : undefined;
      const result = await provider.issue(cfg, {
        competence: invoice.competence,
        id: invoice.id,
        recipientName: invoice.recipientName,
        recipientDoc: invoice.recipientDoc ?? "",
        recipientEmail: invoice.recipientEmail,
        description: invoice.description,
        serviceValue: Number(invoice.serviceValue),
        issValue: Number(invoice.issValue),
        attempt: invoice.providerAttempt || 1,
        dps,
      });
      return await this.repo.update(
        invoice.id,
        {
          status: result.status,
          number: result.number ?? null,
          externalId: result.externalId ?? null,
          protocol: result.protocol ?? null,
          xmlContent: result.xmlContent ?? null,
          pdfUrl: result.pdfUrl ?? null,
          errorMessage: result.errorMessage ?? null,
          issuedAt: result.status === "AUTHORIZED" ? new Date() : null,
        },
        { status: "PROCESSING", providerAttempt: invoice.providerAttempt, externalId: null }
      );
    } catch (err) {
      // Focus: erro de configuração/autenticação (4xx) fica visível na nota e é reemissível.
      // Falha transitória (5xx/rede) segue para o retry da tarefa fiscal.
      if (settings.provider === "FOCUS_NFE" && err instanceof AppError && err.statusCode < 500) {
        return this.repo.update(invoice.id, {
          status: "ERROR",
          errorMessage: err.message.slice(0, 1000),
        });
      }
      // Provedor real: a tarefa fiscal tenta de novo a MESMA tentativa (idempotente).
      if (settings.provider !== "SIMULATED") throw err;
      const message = err instanceof Error ? err.message : "Falha ao emitir a nota.";
      return this.repo.update(invoice.id, {
        status: "ERROR",
        errorMessage: message.slice(0, 1000),
      });
    }
  }

  /**
   * Identidade da DPS por tentativa. Repetir a mesma tentativa reenvia o MESMO payload
   * (mesma `ref`); uma nova tentativa reserva novo número para não colidir com a DPS
   * anterior (erro documentado E0014 da Focus).
   */
  private async reserveFocusDps(settings: TaxInvoiceSettings, invoice: TaxInvoice) {
    const snapshot = (invoice.fiscalSnapshot ?? {}) as Record<string, unknown>;
    const attempt = invoice.providerAttempt || 1;
    const saved = snapshot.focusDps as Record<string, unknown> | undefined;
    if (
      saved &&
      saved.attempt === attempt &&
      Number.isInteger(saved.serie) &&
      Number.isInteger(saved.numero) &&
      typeof saved.dataEmissao === "string" &&
      typeof saved.dataCompetencia === "string"
    ) {
      return {
        serie: saved.serie as number,
        numero: saved.numero as number,
        dataEmissao: saved.dataEmissao,
        dataCompetencia: saved.dataCompetencia,
      };
    }
    const numero = await this.repo.reserveNumber(settings.barbershopId);
    const dps = {
      attempt,
      serie: settings.focusNfeSerie || 1,
      numero,
      dataEmissao: new Date().toISOString(),
      dataCompetencia:
        invoice.competence && /^\d{4}-\d{2}-\d{2}$/.test(invoice.competence)
          ? invoice.competence
          : todayInSaoPaulo(),
    };
    await this.repo.update(invoice.id, {
      fiscalSnapshot: { ...snapshot, focusDps: dps } as Prisma.InputJsonValue,
    });
    return dps;
  }
}
