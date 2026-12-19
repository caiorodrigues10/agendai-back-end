import { createHash } from "node:crypto";
import { Prisma, type TaxInvoiceStatus } from "@prisma/client";
import { CANCEL_ANALYSIS_NOTICE } from "@/modules/invoices/invoiceUseCases";
import { isValidCpfOrCnpj } from "@/modules/invoices/invoiceSchema";
import { roundMoney } from "@/modules/products/inventoryMath";
import type { DemoShowcaseManifestBusiness } from "./demoShowcaseAssets";
import { demoShowcaseFingerprint } from "./demoShowcaseAssets";
import {
  addDaysToCivilDate,
  civilDateToUtcDate,
  demoShowcaseRng,
  demoShowcaseUuid,
  pickWeighted,
  randomInt,
  saoPauloCivilDate,
  type DemoShowcaseRng,
} from "./demoShowcaseHelpers";

/**
 * Dados fiscais do showcase: `TaxInvoiceSettings` (1 por tenant) e 6–14
 * `TaxInvoice` ligadas a atendimentos CONCLUÍDOS dos últimos 60 dias, com mix
 * realista de status (maioria AUTORIZADA, numeração sequencial sem lacunas,
 * pendentes/em processamento, rejeição, erro e cancelamento).
 *
 * Tudo é determinístico (UUIDs por namespace + PRNG semeado por chave, datas
 * derivadas do `today`/`now` do seed e do `completedAt` do atendimento) e
 * idempotente: as execuções reutilizam os mesmos IDs e removem apenas linhas
 * fixture fora do plano atual (janela de 60 dias que anda com a data).
 *
 * Os formatos espelham o módulo de notas (`src/modules/invoices`): forma do
 * `autoDelivery`, do `fiscalSnapshot`, da numeração/provedor simulado, do ISS
 * arredondado em centavos e do aviso de cancelamento em análise.
 */

type Tx = Prisma.TransactionClient;

/** Namespaces de UUID do fixture fiscal (settings e notas). */
export const DEMO_FISCAL_NAMESPACES = {
  settings: "d1a0b032",
  invoice: "d1a0b033",
} as const;

/** Janela dos atendimentos que viram nota (últimos 60 dias civis). */
const FISCAL_WINDOW_DAYS = 60;

/** Estados de canal em `tax_invoices.autoDelivery` (`AutoSendStatus`). */
type AutoSendStatus = "PENDING" | "SENT" | "FAILED";

const EMAIL_AUTO_STATES: Array<[AutoSendStatus, number]> = [
  ["SENT", 6],
  ["PENDING", 3],
  ["FAILED", 1],
];
const WHATSAPP_AUTO_STATES: Array<[AutoSendStatus, number]> = [
  ["SENT", 5],
  ["PENDING", 3],
  ["FAILED", 2],
];

/** Status fixos do mix (1 cada); PENDING (1–2) e AUTORIZADAS entram por rng. */
const FIXED_DEMO_STATUSES: TaxInvoiceStatus[] = ["PROCESSING", "REJECTED", "ERROR", "CANCELED"];

/** Códigos nacionais (LC 116) de 4 dígitos — formato válido para o schema. */
const NATIONAL_SERVICE_CODE_POOL = [
  "0601",
  "0602",
  "1401",
  "0504",
  "0715",
  "1009",
  "1706",
  "1102",
] as const;

/** UF por cidade do fixture (`BUSINESS_LOCATIONS` do seed). */
const CITY_UFS: Record<string, string> = {
  "São Paulo": "SP",
  Campinas: "SP",
  "Santo André": "SP",
  "Rio de Janeiro": "RJ",
  "Belo Horizonte": "MG",
  Curitiba: "PR",
  Brasília: "DF",
  "Porto Alegre": "RS",
  "São Bernardo do Campo": "SP",
  Guarulhos: "SP",
  Niterói: "RJ",
  Diadema: "SP",
  Osasco: "SP",
};

/** Recusa do município: documento do tomador inválido (pt-BR). */
const REJECTED_MESSAGE_PT = "CNPJ/CPF do tomador inválido ou inexistente: rejeição da prefeitura.";
/** Falha de comunicação com o provedor (pt-BR). */
const ERROR_MESSAGE_PT = "Timeout ao consultar o provedor de NFS-e. Tente novamente mais tarde.";
/** Motivo do cancelamento direto (mín. 15 caracteres do schema). */
const CANCELED_REASON_PT = "Serviço cancelado pelo cliente antes da entrega da nota.";
/** Motivo do pedido de cancelamento ainda em análise. */
const CANCEL_REQUEST_REASON_PT = "Cancelamento solicitado pelo cliente: cobrança em duplicidade.";

export interface DemoFiscalService {
  id: string;
  name: string;
  price: number;
}

export interface DemoFiscalInput {
  business: DemoShowcaseManifestBusiness;
  shopId: string;
  services: DemoFiscalService[];
  /** Data civil de São Paulo ("AAAA-MM-DD") do seed — janela e competência. */
  today: string;
  /** Instante de referência do seed (limita emissão/cancelamento ao passado). */
  now: Date;
}

export interface DemoFiscalSummary {
  settingsCount: number;
  invoiceCount: number;
  byStatus: Record<string, number>;
}

interface FiscalCandidate {
  appointmentId: string;
  serviceId: string | null;
  clientId: string | null;
  customerName: string;
  finalPrice: number | null;
  completedAt: Date;
}

function fiscalUuid(namespace: string, key: string): string {
  return demoShowcaseUuid(namespace, `demo-showcase:${key}`);
}

function fiscalFingerprint(value: string): string {
  return demoShowcaseFingerprint(`demo-showcase:${value}`);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Embaralha in-place com o PRNG do fixture (determinístico). */
function shuffleInPlace<T>(items: T[], rng: DemoShowcaseRng): void {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(rng() * (index + 1));
    const current = items[index]!;
    items[index] = items[swap]!;
    items[swap] = current;
  }
}

/** CPF fictício (11 dígitos) com DVs válidos, derivado de chave estável. */
function fakeDemoCpfDigits(seedKey: string): string {
  const hash = demoShowcaseFingerprint(seedKey);
  const digits: number[] = [];
  for (let index = 0; index < 9; index += 1) {
    digits.push(parseInt(hash[index % hash.length], 16) % 10);
  }
  // Evita sequências óbvias (000.000.000-00 etc.), rejeitadas pelo validador.
  if (digits.every((digit) => digit === digits[0])) {
    digits[8] = (digits[8] + 3) % 10;
  }
  const dv = (base: number[], places: number): number => {
    let sum = 0;
    for (let index = 0; index < places; index += 1) sum += base[index] * (places + 1 - index);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  const dv1 = dv(digits, 9);
  const dv2 = dv([...digits, dv1], 10);
  return [...digits, dv1, dv2].join("");
}

/** CNPJ fictício (14 dígitos, matriz 0001) com DVs válidos. */
function fakeDemoCnpjDigits(seedKey: string): string {
  const hash = demoShowcaseFingerprint(seedKey);
  const digits: number[] = [];
  for (let index = 0; index < 8; index += 1) {
    digits.push(parseInt(hash[index % hash.length], 16) % 10);
  }
  digits.push(0, 0, 0, 1);
  if (digits.slice(0, 8).every((digit) => digit === digits[0])) {
    digits[0] = (digits[0] + 5) % 10;
  }
  const dv = (base: number[], weights: readonly number[]): number => {
    const sum = weights.reduce((acc, weight, index) => acc + base[index] * weight, 0);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  const dv1 = dv(digits, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const dv2 = dv([...digits, dv1], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return [...digits, dv1, dv2].join("");
}

function stripAccents(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/gu, "");
}

/** Parte local de e-mail fictícia em ASCII minúsculo (pontos preservados). */
function emailLocalPart(value: string): string {
  const slug = stripAccents(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ".")
    .replace(/^\.+|\.+$/gu, "")
    .slice(0, 60);
  return slug || "cliente";
}

/** CPF do tomador: o do cadastro do cliente quando válido, senão um fictício. */
function recipientDocFor(candidate: FiscalCandidate, clientNotes: string | null): string {
  const parsed = clientNotes?.match(/CPF:\s*([\d./-]+)/)?.[1]?.replace(/\D/g, "");
  if (parsed && isValidCpfOrCnpj(parsed)) return parsed;
  return fakeDemoCpfDigits(`fiscal-doc:${candidate.appointmentId}`);
}

/**
 * E-mail do tomador no domínio do fixture (`@agendai.local`): usa a parte
 * local do cadastro do cliente quando existir.
 */
function recipientEmailFor(candidate: FiscalCandidate, clientNotes: string | null): string {
  const cadastro = clientNotes?.match(/E-mail:\s*([^\s]+)/)?.[1];
  const local = emailLocalPart(cadastro?.split("@")[0] ?? candidate.customerName);
  return `${local}@agendai.local`;
}

/** Valor cobrado do atendimento (finalPrice) ou preço de tabela do serviço. */
function candidateValue(
  candidate: FiscalCandidate,
  serviceById: Map<string, DemoFiscalService>
): number | null {
  const value = candidate.finalPrice ?? serviceById.get(candidate.serviceId ?? "")?.price ?? null;
  return value !== null && value > 0 ? roundMoney(value) : null;
}

/**
 * XML no formato exato do provedor simulado (`SimulatedInvoiceProvider`).
 * O simulado não publica PDF (`pdfUrl: null`); o DTO monta a rota sob demanda.
 */
function buildSimulatedXml(input: {
  environment: string;
  number: string;
  cnpj: string;
  recipientName: string;
  recipientDoc: string;
  description: string;
  serviceValue: number;
  issValue: number;
}): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<NFSeSimulada ambiente="${input.environment}">` +
    `<Numero>${input.number}</Numero>` +
    `<Prestador><CNPJ>${escapeXml(input.cnpj)}</CNPJ></Prestador>` +
    `<Tomador><Nome>${escapeXml(input.recipientName)}</Nome>` +
    `<Documento>${escapeXml(input.recipientDoc)}</Documento></Tomador>` +
    `<Discriminacao>${escapeXml(input.description)}</Discriminacao>` +
    `<ValorServicos>${input.serviceValue.toFixed(2)}</ValorServicos>` +
    `<ValorIss>${input.issValue.toFixed(2)}</ValorIss>` +
    `</NFSeSimulada>`
  );
}

/** Chave de requisição do módulo de notas: mesmo escopo e mesmo hash. */
function requestHashFor(input: {
  appointmentId: string;
  competence: string;
  recipientName: string;
  recipientDoc: string;
  recipientEmail: string;
  items: Array<{
    serviceId: string | null;
    description: string;
    quantity: number;
    unitAmountCents: number;
  }>;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.appointmentId,
        input.competence,
        input.recipientName,
        input.recipientDoc,
        input.recipientEmail,
        input.items.map((item) => [
          item.serviceId,
          item.description,
          item.quantity,
          item.unitAmountCents,
        ]),
      ])
    )
    .digest("hex");
}

/** Instante derivado de uma base, sempre no passado em relação ao `now`. */
function deriveAt(base: Date, minutes: number, now: Date): Date {
  return new Date(Math.min(base.getTime() + minutes * 60_000, now.getTime() - 60_000));
}

/**
 * Popula `TaxInvoiceSettings` (1 por tenant) e as notas fiscais de serviço do
 * showcase. Chamado na transação por negócio, logo após a densidade (precisa
 * dos atendimentos CONCLUÍDOS já gravados).
 */
export async function seedDemoShowcaseFiscal(
  tx: Tx,
  input: DemoFiscalInput
): Promise<DemoFiscalSummary> {
  const { business, shopId, services, today, now } = input;
  const summary: DemoFiscalSummary = { settingsCount: 0, invoiceCount: 0, byStatus: {} };

  // RLS local à mesma transação: leituras e escritas enxergam só este tenant.
  await tx.$executeRaw`SELECT set_config('app.current_barbershop_id', ${shopId}, TRUE)`;

  const shop = await tx.barbershop.findUnique({
    where: { id: shopId },
    select: { name: true, city: true },
  });

  // ── Plano determinístico do mix de status ──────────────────────────────────
  const planRng = demoShowcaseRng(`fiscal-plan:${business.id}`);
  const pendingCount = randomInt(planRng, 1, 2);
  // AUTORIZADAS são maioria estrita: authorized > pending + 4 (total/2).
  const authorizedTarget = Math.min(8, Math.max(randomInt(planRng, 6, 8), pendingCount + 5));
  const statusPlan: TaxInvoiceStatus[] = [
    ...Array.from({ length: authorizedTarget }, () => "AUTHORIZED" as TaxInvoiceStatus),
    ...Array.from({ length: pendingCount }, () => "PENDING" as TaxInvoiceStatus),
    ...FIXED_DEMO_STATUSES,
  ];
  shuffleInPlace(statusPlan, planRng);
  const targetCount = statusPlan.length; // 11..14 notas por negócio

  // ── Atendimentos concluídos na janela de 60 dias ──────────────────────────
  const windowStart = civilDateToUtcDate(addDaysToCivilDate(today, -FISCAL_WINDOW_DAYS));
  const appointments = await tx.appointment.findMany({
    where: {
      barbershopId: shopId,
      status: "COMPLETED",
      comboId: null,
      completedAt: { gte: windowStart },
    },
    select: {
      id: true,
      serviceId: true,
      clientId: true,
      customerName: true,
      finalPrice: true,
      completedAt: true,
    },
  });

  const serviceById = new Map(services.map((service) => [service.id, service]));
  const candidates: FiscalCandidate[] = [];
  for (const row of appointments) {
    if (!row.completedAt) continue;
    const candidate: FiscalCandidate = {
      appointmentId: row.id,
      serviceId: row.serviceId,
      clientId: row.clientId,
      customerName: row.customerName,
      finalPrice: row.finalPrice,
      completedAt: row.completedAt,
    };
    if (candidateValue(candidate, serviceById) === null) continue;
    candidates.push(candidate);
  }
  // Ranking por hash: escolhe atendimentos espalhados pela janela, sempre os
  // mesmos para a mesma entrada (mesmos IDs entre execuções).
  candidates.sort((left, right) =>
    fiscalFingerprint(`fiscal-rank:${left.appointmentId}`).localeCompare(
      fiscalFingerprint(`fiscal-rank:${right.appointmentId}`)
    )
  );
  const planned = candidates.slice(0, targetCount);
  planned.sort(
    (left, right) =>
      left.completedAt.getTime() - right.completedAt.getTime() ||
      left.appointmentId.localeCompare(right.appointmentId)
  );

  const clientIds = [
    ...new Set(
      planned.map((candidate) => candidate.clientId).filter((id): id is string => Boolean(id))
    ),
  ];
  const clients =
    clientIds.length > 0
      ? await tx.salonClient.findMany({
          where: { id: { in: clientIds } },
          select: { id: true, notes: true },
        })
      : [];
  const notesByClient = new Map(clients.map((client) => [client.id, client.notes]));

  // ── Notas planejadas (status, destinatário, valores, datas) ────────────────
  interface FiscalDraft {
    candidate: FiscalCandidate;
    status: TaxInvoiceStatus;
    id: string;
    serviceValue: number;
    issValue: number;
    competence: string;
    description: string;
    items: Array<{
      serviceId: string | null;
      description: string;
      quantity: number;
      unitAmountCents: number;
    }>;
    recipientName: string;
    recipientDoc: string;
    recipientEmail: string;
    issuedAt: Date | null;
    number: string | null;
  }

  const drafts: FiscalDraft[] = planned.map((candidate, index) => {
    const status = statusPlan[index]!;
    const rng = demoShowcaseRng(`fiscal:${business.id}:${candidate.appointmentId}`);
    const service = serviceById.get(candidate.serviceId ?? "");
    const serviceValue = candidateValue(candidate, serviceById)!;
    const serviceCents = Math.round(serviceValue * 100);
    const issRate = Number(settingsIssRate(business.id));
    const issValue = Math.round((serviceCents * issRate) / 100) / 100;
    const competence = saoPauloCivilDate(candidate.completedAt).slice(0, 7);
    const description = (service?.name ?? "Serviço").slice(0, 200);
    const notes = candidate.clientId ? (notesByClient.get(candidate.clientId) ?? null) : null;
    const issuedAt =
      status === "AUTHORIZED" ? deriveAt(candidate.completedAt, randomInt(rng, 5, 90), now) : null;

    return {
      candidate,
      status,
      id: fiscalUuid(
        DEMO_FISCAL_NAMESPACES.invoice,
        `invoice:${business.id}:${candidate.appointmentId}`
      ),
      serviceValue,
      issValue,
      competence,
      description,
      items: [
        {
          serviceId: service?.id ?? null,
          description,
          quantity: 1,
          unitAmountCents: serviceCents,
        },
      ],
      recipientName: candidate.customerName.slice(0, 200),
      recipientDoc: recipientDocFor(candidate, notes),
      recipientEmail: recipientEmailFor(candidate, notes),
      issuedAt,
      number: null,
    };
  });

  // Numeração sequencial e sem lacunas entre as AUTORIZADAS (por emissão).
  const authorized = drafts
    .filter((draft) => draft.issuedAt !== null)
    .sort(
      (left, right) =>
        left.issuedAt!.getTime() - right.issuedAt!.getTime() || left.id.localeCompare(right.id)
    );
  authorized.forEach((draft, index) => {
    draft.number = String(index + 1).padStart(6, "0");
  });

  // ── Limpeza de linhas fixture fora do plano (janela anda com a data) ───────
  // O filtro é em JS: `id` é UUID no schema, sem `startsWith` no Prisma.
  const plannedIds = new Set(drafts.map((draft) => draft.id));
  const fixturePrefix = `${DEMO_FISCAL_NAMESPACES.invoice}-`;
  const existingIds = await tx.taxInvoice.findMany({
    where: { barbershopId: shopId },
    select: { id: true },
  });
  const staleIds = existingIds
    .map((row) => row.id)
    .filter((id) => id.startsWith(fixturePrefix) && !plannedIds.has(id));
  if (staleIds.length > 0) {
    await tx.taxInvoice.deleteMany({ where: { id: { in: staleIds } } });
  }

  // ── Settings fiscais do tenant ─────────────────────────────────────────────
  const settingsData: Prisma.TaxInvoiceSettingsUncheckedCreateInput = {
    id: fiscalUuid(DEMO_FISCAL_NAMESPACES.settings, `settings:${shopId}`),
    barbershopId: shopId,
    enabled: true,
    provider: "SIMULATED",
    environment: "HOMOLOGATION",
    cnpj: fakeDemoCnpjDigits(`fiscal-cnpj:${business.id}`),
    legalName: `${shop?.name?.trim() || "Estabelecimento Demonstração"} Serviços Ltda`,
    municipalRegistration: null,
    serviceCode: serviceCodeFor(business.id).national,
    municipalServiceCode: serviceCodeFor(business.id).municipal,
    taxRegime: "SIMPLES_NACIONAL",
    city: shop?.city?.trim() || "São Paulo",
    state: CITY_UFS[shop?.city?.trim() ?? ""] ?? "SP",
    issRate: settingsIssRate(business.id),
    nextNumber: authorized.length + 1,
    certificateEnc: null,
    certificatePasswordEnc: null,
    certificateFileName: null,
    certificateUploadedAt: null,
    certificateExpiresAt: null,
    notaasApiKeyEnc: null,
    projectId: null,
    ...autoIssueFlags(business.id),
    serviceTaxes: services.map((service) => ({
      serviceId: service.id,
      serviceCode: serviceCodeFor(business.id).national,
      municipalServiceCode: serviceCodeFor(business.id).municipal,
      issRate: settingsIssRate(business.id),
    })) as Prisma.InputJsonValue,
  };
  await tx.taxInvoiceSettings.upsert({
    where: { barbershopId: shopId },
    create: settingsData,
    update: settingsData,
  });
  summary.settingsCount = 1;

  // ── Notas ──────────────────────────────────────────────────────────────────
  // Pelo menos uma AUTORIZADA com pedido de cancelamento em análise.
  const cancelRng = demoShowcaseRng(`fiscal-cancel:${business.id}`);
  const cancelCandidate =
    authorized.length > 0 ? authorized[randomInt(cancelRng, 0, authorized.length - 1)] : null;

  for (const draft of drafts) {
    const rng = demoShowcaseRng(`fiscal:${business.id}:${draft.candidate.appointmentId}`);
    const authorizedRow = draft.issuedAt !== null;
    const cancelRequested = cancelCandidate?.id === draft.id;
    const issuedAt = draft.issuedAt;
    const number = authorizedRow ? draft.number! : null;
    const serviceCode = serviceCodeFor(business.id);

    const items = draft.items as Prisma.InputJsonValue;
    const fiscalSnapshot: Prisma.InputJsonValue = {
      serviceCode: serviceCode.national,
      municipalServiceCode: serviceCode.municipal,
      issRate: Number(settingsIssRate(business.id)),
      requestHash: requestHashFor({
        appointmentId: draft.candidate.appointmentId,
        competence: draft.competence,
        recipientName: draft.recipientName,
        recipientDoc: draft.recipientDoc,
        recipientEmail: draft.recipientEmail,
        items: draft.items,
      }),
      provider: "SIMULATED",
      environment: "HOMOLOGATION",
      cnpj: settingsData.cnpj,
      projectId: null,
    };

    const autoDelivery: Prisma.InputJsonValue | typeof Prisma.DbNull = authorizedRow
      ? {
          EMAIL: {
            status: pickWeighted(rng, EMAIL_AUTO_STATES),
            updatedAt: deriveAt(issuedAt!, 2, now).toISOString(),
          },
          WHATSAPP: {
            status: pickWeighted(rng, WHATSAPP_AUTO_STATES),
            updatedAt: deriveAt(issuedAt!, 5, now).toISOString(),
          },
        }
      : Prisma.DbNull;

    const resendEmailCount = authorizedRow ? randomInt(rng, 0, 2) : 0;
    const resendWhatsAppCount = authorizedRow ? randomInt(rng, 0, 1) : 0;
    const resendWindowStartedAt =
      authorizedRow && resendEmailCount + resendWhatsAppCount > 0
        ? deriveAt(issuedAt!, randomInt(rng, 10, 240), now)
        : null;

    const data: Prisma.TaxInvoiceUncheckedCreateInput = {
      id: draft.id,
      barbershopId: shopId,
      appointmentId: draft.candidate.appointmentId,
      number,
      externalId: authorizedRow ? `SIM-${draft.id}` : null,
      protocol: authorizedRow ? `SIM-${issuedAt!.getTime()}` : null,
      status: draft.status,
      recipientName: draft.recipientName,
      recipientDoc: draft.recipientDoc,
      recipientEmail: draft.recipientEmail,
      description: draft.description.slice(0, 1000),
      items,
      serviceValue: draft.serviceValue,
      issValue: draft.issValue,
      xmlContent: authorizedRow
        ? buildSimulatedXml({
            environment: "HOMOLOGATION",
            number: number!,
            cnpj: settingsData.cnpj,
            recipientName: draft.recipientName,
            recipientDoc: draft.recipientDoc,
            description: draft.description,
            serviceValue: draft.serviceValue,
            issValue: draft.issValue,
          })
        : null,
      pdfUrl: null,
      idempotencyKey: `demo-showcase:${draft.id}`.slice(0, 100),
      // Cancelamento direto zera a chave única no gatilho do banco.
      operationKey:
        draft.status === "CANCELED"
          ? null
          : `${shopId}-${draft.candidate.appointmentId}`.toLowerCase(),
      errorMessage:
        draft.status === "REJECTED"
          ? REJECTED_MESSAGE_PT
          : draft.status === "ERROR"
            ? ERROR_MESSAGE_PT
            : cancelRequested
              ? CANCEL_ANALYSIS_NOTICE
              : null,
      issuedAt,
      canceledAt:
        draft.status === "CANCELED"
          ? deriveAt(draft.candidate.completedAt, randomInt(rng, 15, 240), now)
          : null,
      cancelReason:
        draft.status === "CANCELED"
          ? CANCELED_REASON_PT
          : cancelRequested
            ? CANCEL_REQUEST_REASON_PT
            : null,
      cancelRequestedAt: cancelRequested ? deriveAt(draft.issuedAt!, 30, now) : null,
      // `ERROR` reflete a 5ª falha (o worker só marca FAILED no 5º `attempt`).
      providerAttempt: draft.status === "ERROR" ? 5 : 1,
      resendEmailCount,
      resendWhatsAppCount,
      resendWindowStartedAt,
      autoDelivery,
      competence: draft.competence,
      fiscalSnapshot,
    };
    await tx.taxInvoice.upsert({
      where: { id: draft.id },
      create: data,
      update: data,
    });

    summary.invoiceCount += 1;
    summary.byStatus[draft.status] = (summary.byStatus[draft.status] ?? 0) + 1;
  }

  return summary;
}

/** Alíquota ISS do tenant: 2,00% a 5,00% com duas casas (mesma nas regras). */
function settingsIssRate(businessId: string): number {
  const rng = demoShowcaseRng(`fiscal-iss-rate:${businessId}`);
  return Math.round((2 + rng() * 3) * 100) / 100;
}

/** Código nacional (4 dígitos) + código municipal (3 dígitos) do tenant. */
function serviceCodeFor(businessId: string): { national: string; municipal: string } {
  const hash = demoShowcaseFingerprint(`fiscal-service-code:${businessId}`);
  const national =
    NATIONAL_SERVICE_CODE_POOL[parseInt(hash.slice(0, 4), 16) % NATIONAL_SERVICE_CODE_POOL.length];
  const municipal = String(parseInt(hash.slice(4, 8), 16) % 1000).padStart(3, "0");
  return { national, municipal };
}

/** Flags de emissão/envio automático variando por negócio (hash do tenant). */
function autoIssueFlags(businessId: string): {
  autoIssue: boolean;
  autoEmail: boolean;
  autoWhatsapp: boolean;
} {
  const flags = parseInt(
    demoShowcaseFingerprint(`fiscal-auto-flags:${businessId}`).slice(0, 6),
    16
  );
  return {
    autoIssue: (flags & 1) === 1,
    autoEmail: (flags & 2) === 2,
    autoWhatsapp: (flags & 4) === 4,
  };
}
