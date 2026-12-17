import { accountingFilter } from "./accountingFilter";
import archiver from "archiver";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import type { TaxInvoiceStatus } from "@prisma/client";
import type { InvoiceUseCases } from "./invoiceUseCases";

/**
 * Exportação contábil mensal das notas fiscais de um salão.
 *
 * Gera um ZIP em streaming (sem montar o arquivo inteiro em memória) com:
 * - `notas-AAAA-MM.csv` — uma linha por nota do mês (padrão Excel pt-BR:
 *   BOM, separador `;`, CRLF, valores em formato brasileiro);
 * - `resumo-AAAA-MM.csv` — contagens e totais por status, total geral e
 *   contagem de XMLs incluídos/falhos;
 * - `xml/<numero>.xml` — XML de emissão das notas autorizadas/canceladas,
 *   obtido via `useCases.getXml` (nunca lido direto do banco);
 * - `xml/<numero>-cancelamento.xml` — XML de cancelamento, quando o
 *   provedor o disponibiliza (ausência é comum e não é falha);
 * - `falhas-xml-AAAA-MM.csv` — só quando algum XML de emissão não pôde ser
 *   incluído (motivo genérico, sem detalhe do provedor).
 *
 * Período: mês de referência no fuso de Brasília (UTC-3, mesma regra de
 * `startOfMonthBrt`). Entram as notas emitidas no mês, as canceladas no mês
 * e as ainda sem emissão criadas no mês — uma nota emitida e cancelada em
 * meses diferentes aparece nas duas exportações, cada uma com suas datas.
 *
 * Limites (validados ANTES de abrir o stream, para a rota responder erro em
 * vez de um ZIP cortado): no máximo `ACCOUNTING_LIMITS.maxInvoices` notas
 * no mês e buscas paginadas em lotes; cada XML até `maxXmlBytes` e o total
 * de XMLs até `maxTotalXmlBytes` — XML acima do limite vira linha em
 * `falhas-xml-*.csv`, sem derrubar a exportação inteira.
 */

// Tipos e invariantes apenas se relacionam por TaxInvoiceStatus; não altere.
export const ACCOUNTING_LIMITS = {
  maxInvoices: 5_000,
  batchSize: 200,
  maxXmlBytes: 1024 * 1024,
  maxTotalXmlBytes: 50 * 1024 * 1024,
} as const;

const STATUS_PT: Record<TaxInvoiceStatus, string> = {
  PENDING: "Pendente",
  PROCESSING: "Processando",
  AUTHORIZED: "Autorizada",
  REJECTED: "Rejeitada",
  ERROR: "Erro",
  CANCELED: "Cancelada",
};

const ALL_STATUSES: TaxInvoiceStatus[] = [
  "PENDING",
  "PROCESSING",
  "AUTHORIZED",
  "REJECTED",
  "ERROR",
  "CANCELED",
];

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Nome sugerido para o download (a rota decide o `Content-Disposition`). */
export function accountingZipFileName(month: string): string {
  return `contabil-${parseMonth(month).label}.zip`;
}

function parseMonth(month: unknown): { label: string; start: Date; end: Date } {
  const match = typeof month === "string" ? MONTH_RE.exec(month.trim()) : null;
  if (!match) {
    throw new AppError("Mês inválido. Use o formato AAAA-MM (ex.: 2026-11).", 400);
  }
  const year = Number(match[1]);
  if (year < 2000 || year > 2100) {
    throw new AppError("Mês inválido. Use o formato AAAA-MM (ex.: 2026-11).", 400);
  }
  const monthNumber = Number(match[2]);
  // Início/fim do mês em Brasília (UTC-3) expressos em UTC; `Date.UTC`
  // transborda dezembro para janeiro do ano seguinte no `end`.
  return {
    label: `${match[1]}-${match[2]}`,
    start: new Date(Date.UTC(year, monthNumber - 1, 1, 3)),
    end: new Date(Date.UTC(year, monthNumber, 1, 3)),
  };
}

function toCents(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** Centavos inteiros → texto pt-BR com milhar e vírgula (sem ponto flutuante). */
function formatBrlCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const intPart = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}${intPart},${String(abs % 100).padStart(2, "0")}`;
}

/** Data no formato `dd/mm/aaaa hh:mm:ss` em Brasília (UTC-3), ou "" se nula. */
function formatDateBrt(value: Date | null): string {
  if (!value) return "";
  const shifted = new Date(value.getTime() - BRT_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${pad(shifted.getUTCDate())}/${pad(shifted.getUTCMonth() + 1)}/${shifted.getUTCFullYear()} ` +
    `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`
  );
}

/**
 * Célula de CSV segura para Excel pt-BR: remove caracteres de controle,
 * neutraliza fórmulas (prefixo `'` em `= + @` inicial e em `-` não numérico,
 * mesma regra de `dataExport/builders/sheetHelpers`) e entre aspas quando o
 * texto tem `;`, aspas ou quebra de linha.
 */
function csvEscape(value: string): string {
  let text = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code < 32 && ch !== "\t" && ch !== "\n" && ch !== "\r") || code === 127) continue;
    text += ch;
  }
  if (/^[=+@\t\r]/.test(text) || (text.startsWith("-") && !/^-?\d+(?:[.,]\d+)?$/.test(text))) {
    text = `'${text}`;
  }
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvLine(values: Array<string | null | undefined>): string {
  return values.map((v) => csvEscape(v ?? "")).join(";");
}

/** Nome-base seguro do arquivo XML, sem caminhos nem travessia (`Zip Slip`). */
function xmlBaseName(number: string | null, id: string): string {
  const cleaned = (number ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.-]+/, "")
    .replace(/[.-]+$/, "")
    .slice(0, 80);
  if (cleaned) return cleaned;
  return `sem-numero-${id.replace(/[^A-Za-z0-9-]/g, "").slice(0, 36)}`;
}

const INVOICE_SELECT = {
  id: true,
  number: true,
  status: true,
  recipientName: true,
  recipientDoc: true,
  description: true,
  serviceValue: true,
  issValue: true,
  protocol: true,
  issuedAt: true,
  canceledAt: true,
  cancelReason: true,
  createdAt: true,
} as const;

interface ExportRow {
  id: string;
  number: string | null;
  status: TaxInvoiceStatus;
  recipientName: string;
  recipientDoc: string | null;
  description: string;
  serviceCents: number;
  issCents: number;
  protocol: string | null;
  issuedAt: Date | null;
  createdAt: Date;
  canceledAt: Date | null;
  cancelReason: string | null;
  fileBase: string;
  hasEmissionXml: boolean;
  hasCancelXml: boolean;
}

interface XmlFailure {
  invoiceId: string;
  number: string | null;
  reason: string;
}

const NOTAS_HEADER = [
  "Número",
  "Status",
  "Emitida em",
  "Criada em",
  "Cancelada em",
  "Tomador",
  "Documento",
  "Descrição",
  "Valor do serviço (R$)",
  "Valor do ISS (R$)",
  "Protocolo",
  "XML de emissão",
  "XML de cancelamento",
  "Motivo do cancelamento",
  "ID da nota",
];

function buildNotasCsv(rows: ExportRow[]): string {
  const lines = [csvLine(NOTAS_HEADER)];
  for (const r of rows) {
    lines.push(
      csvLine([
        r.number,
        STATUS_PT[r.status],
        formatDateBrt(r.issuedAt),
        formatDateBrt(r.createdAt),
        formatDateBrt(r.canceledAt),
        r.recipientName,
        r.recipientDoc,
        r.description,
        formatBrlCents(r.serviceCents),
        formatBrlCents(r.issCents),
        r.protocol,
        r.hasEmissionXml ? "Sim" : "Não",
        r.hasCancelXml ? "Sim" : "Não",
        r.status === "CANCELED" ? r.cancelReason : null,
        r.id,
      ])
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function buildResumoCsv(params: {
  label: string;
  barbershopId: string;
  rows: ExportRow[];
  xmlIncluded: number;
  xmlFailures: number;
}): string {
  const perStatus = new Map<TaxInvoiceStatus, { count: number; service: number; iss: number }>(
    ALL_STATUSES.map((s) => [s, { count: 0, service: 0, iss: 0 }])
  );
  let total = { count: 0, service: 0, iss: 0 };
  for (const r of params.rows) {
    const bucket = perStatus.get(r.status);
    if (bucket) {
      bucket.count += 1;
      bucket.service += r.serviceCents;
      bucket.iss += r.issCents;
    }
    total = {
      count: total.count + 1,
      service: total.service + r.serviceCents,
      iss: total.iss + r.issCents,
    };
  }
  const lines = [
    csvLine(["relatório", "contábil-mensal", ""]),
    csvLine(["período", params.label, ""]),
    csvLine(["estabelecimentoId", params.barbershopId, ""]),
    "",
    csvLine(["item", "quantidade", "valorServiço", "valorISS"]),
  ];
  for (const status of ALL_STATUSES) {
    const b = perStatus.get(status);
    lines.push(
      csvLine([
        STATUS_PT[status],
        String(b?.count ?? 0),
        formatBrlCents(b?.service ?? 0),
        formatBrlCents(b?.iss ?? 0),
      ])
    );
  }
  lines.push(
    csvLine([
      "Total",
      String(total.count),
      formatBrlCents(total.service),
      formatBrlCents(total.iss),
    ]),
    csvLine(["Arquivos XML incluídos", String(params.xmlIncluded), "", ""]),
    csvLine(["Falhas de XML de emissão", String(params.xmlFailures), "", ""])
  );
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function buildFalhasCsv(failures: XmlFailure[]): string {
  const lines = [csvLine(["Tipo", "ID da nota", "Número", "Motivo"])];
  for (const f of failures) {
    lines.push(csvLine(["Emissão", f.invoiceId, f.number, f.reason]));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/**
 * Exporta as notas do mês de um salão como ZIP em streaming.
 *
 * Validações e o limite de quantidade lançam `AppError` antes de retornar
 * qualquer stream; falhas durante a geração encerram o stream com erro.
 * A autorização de acesso ao salão é responsabilidade da rota chamadora.
 */
export async function accountingZip(
  barbershopId: string,
  month: string,
  useCases: InvoiceUseCases
): Promise<NodeJS.ReadableStream> {
  const tenantId = typeof barbershopId === "string" ? barbershopId.trim() : "";
  if (!tenantId || tenantId.length > 100) {
    throw new AppError("Estabelecimento inválido.", 400);
  }
  const { label, start, end } = parseMonth(month);
  if (!useCases || typeof useCases.getXml !== "function") {
    throw new AppError("Serviço de notas fiscais inválido para a exportação contábil.", 400);
  }

  const where = accountingFilter(tenantId, start, end);
  const total = await prisma.taxInvoice.count({ where });
  if (total > ACCOUNTING_LIMITS.maxInvoices) {
    throw new AppError(
      `O mês possui ${total} notas, acima do limite de ${ACCOUNTING_LIMITS.maxInvoices} da exportação contábil.`,
      413
    );
  }

  const archive = archiver("zip", { zlib: { level: 3 } });
  let archiveError: Error | null = null;
  archive.on("error", (err: Error) => {
    archiveError = err;
  });

  const produce = async (): Promise<void> => {
    const rows: ExportRow[] = [];
    const failures: XmlFailure[] = [];
    const usedNames = new Set<string>();
    let xmlIncluded = 0;
    let xmlBytes = 0;

    const uniqueName = (fileBase: string, invoiceId: string, suffix: string): string => {
      const shortId = invoiceId.replace(/[^A-Za-z0-9-]/g, "").slice(0, 8);
      let candidate = `xml/${fileBase}${suffix}.xml`;
      if (usedNames.has(candidate)) candidate = `xml/${fileBase}-${shortId}${suffix}.xml`;
      let attempt = 2;
      while (usedNames.has(candidate)) {
        candidate = `xml/${fileBase}-${shortId}-${attempt}${suffix}.xml`;
        attempt += 1;
      }
      usedNames.add(candidate);
      return candidate;
    };

    /** Anexa um XML respeitando os limites por arquivo e total. */
    const appendXml = (xml: unknown, name: string): boolean => {
      if (typeof xml !== "string") return false;
      const bytes = Buffer.byteLength(xml, "utf8");
      if (bytes > ACCOUNTING_LIMITS.maxXmlBytes) return false;
      if (xmlBytes + bytes > ACCOUNTING_LIMITS.maxTotalXmlBytes) return false;
      archive.append(xml, { name });
      xmlBytes += bytes;
      xmlIncluded += 1;
      return true;
    };

    for (let skip = 0; ; skip += ACCOUNTING_LIMITS.batchSize) {
      if (archiveError) throw archiveError;
      const batch = await prisma.taxInvoice.findMany({
        where,
        select: INVOICE_SELECT,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        skip,
        take: ACCOUNTING_LIMITS.batchSize,
      });
      if (batch.length === 0) break;

      for (const invoice of batch) {
        const row: ExportRow = {
          id: invoice.id,
          number: invoice.number,
          status: invoice.status,
          recipientName: invoice.recipientName,
          recipientDoc: invoice.recipientDoc,
          description: invoice.description,
          serviceCents: toCents(invoice.serviceValue),
          issCents: toCents(invoice.issValue),
          protocol: invoice.protocol,
          issuedAt: invoice.issuedAt,
          createdAt: invoice.createdAt,
          canceledAt: invoice.canceledAt,
          cancelReason: invoice.cancelReason,
          fileBase: xmlBaseName(invoice.number, invoice.id),
          hasEmissionXml: false,
          hasCancelXml: false,
        };
        rows.push(row);

        if (invoice.status === "AUTHORIZED" || invoice.status === "CANCELED") {
          try {
            const xml = await useCases.getXml(tenantId, row.id);
            if (
              typeof xml === "string" &&
              Buffer.byteLength(xml, "utf8") > ACCOUNTING_LIMITS.maxXmlBytes
            ) {
              failures.push({
                invoiceId: row.id,
                number: row.number,
                reason: "XML excede o limite de tamanho",
              });
            } else if (
              typeof xml === "string" &&
              xmlBytes + Buffer.byteLength(xml, "utf8") > ACCOUNTING_LIMITS.maxTotalXmlBytes
            ) {
              failures.push({
                invoiceId: row.id,
                number: row.number,
                reason: "XML excede o limite total da exportação",
              });
            } else {
              row.hasEmissionXml = appendXml(xml, uniqueName(row.fileBase, row.id, ""));
              if (!row.hasEmissionXml) {
                failures.push({
                  invoiceId: row.id,
                  number: row.number,
                  reason: "Erro ao obter o XML",
                });
              }
            }
          } catch (err) {
            const reason =
              err instanceof AppError && err.statusCode === 404
                ? "XML indisponível"
                : "Erro ao obter o XML";
            failures.push({ invoiceId: row.id, number: row.number, reason });
          }
        }

        if (invoice.status === "CANCELED") {
          // Melhor esforço: XML de cancelamento só existe em nota de provedor
          // real, então a ausência é esperada e não entra nas falhas.
          try {
            const xml = await useCases.getXml(tenantId, row.id, "cancel");
            row.hasCancelXml = appendXml(xml, uniqueName(row.fileBase, row.id, "-cancelamento"));
          } catch {
            row.hasCancelXml = false;
          }
        }
      }
      if (batch.length < ACCOUNTING_LIMITS.batchSize) break;
    }

    if (failures.length > 0) {
      archive.append(buildFalhasCsv(failures), { name: `falhas-xml-${label}.csv` });
    }
    archive.append(buildNotasCsv(rows), { name: `notas-${label}.csv` });
    archive.append(
      buildResumoCsv({
        label,
        barbershopId: tenantId,
        rows,
        xmlIncluded,
        xmlFailures: failures.length,
      }),
      { name: `resumo-${label}.csv` }
    );
    await archive.finalize();
  };

  void produce().catch((err: unknown) => {
    if (!archiveError) {
      archive.destroy(err instanceof Error ? err : new Error("Falha na exportação contábil."));
    }
  });

  return archive;
}
