import { AppError } from "@/shared/errors/AppError";
import { cancelInvoiceSchema, normalizeBrazilPhone } from "@/modules/invoices/invoiceSchema";
import type { FrontInvoiceStatus } from "@/modules/invoices/invoiceSchema";
import { maskPhone } from "../messages";
import {
  INVOICEABLE_MAX_WINDOW_DAYS,
  INVOICEABLE_WINDOW_DAYS,
  type InvoiceBlockReason,
  type OwnerBotFiscalReadiness,
  type OwnerBotInvoice,
  type OwnerBotInvoiceable,
  type OwnerBotResendChannel,
} from "../ownerBotInvoiceActions";
import { formatBRL } from "./money";
import { findByName, normalizeName, truncateMessage, writeSummary } from "./helpers";
import type {
  OwnerBotCommand,
  OwnerBotCommandContext,
  OwnerBotCommandOutcome,
  OwnerBotEntities,
} from "./types";

/**
 * Comandos de NFS-e do assistente (categoria FINANCEIRO).
 *
 * - READ: `invoice.list`, `invoice.status`.
 * - WRITE: `invoice.reissue`, `invoice.resend`.
 * - SENSITIVE (digitar CONFIRMAR, ato fiscal): `invoice.issue`, `invoice.cancel`.
 *
 * Regras fiscais ficam em `InvoiceUseCases`; aqui só se escolhe a nota,
 * se confirma e se traduz a recusa em texto fixo (o bot não repassa a
 * mensagem de `AppError` ao dono).
 */

/** "nota" genérica, "nota fiscal", "nfs-e" ou "nfse". */
const NOTA = "(?:notas?(?: fiscal| fiscais)?|nfs-?e|nfse)";
/** Termos que só existem no universo fiscal (nunca "qual minha nota"). */
const FISCAL = "(?:notas? (?:fiscal|fiscais)|nfs-?e|nfse)";
/** Marcas de reemissão: mandam para `reissue`, nunca para `issue`. */
const AGAIN =
  "(?:de novo|denovo|novamente|outra vez|rejeitada|rejeitadas|com erro|deu erro|falhou|refazer|refaca)";

const CANCEL_REASON_MIN = 15;
const CANCEL_REASON_MAX = 255;
const CANDIDATE_LIMIT = 20;
const LIST_LIMIT = 8;

const STATUS_LABEL: Record<FrontInvoiceStatus, string> = {
  DRAFT: "pendente",
  PROCESSING: "em processamento ⏳",
  ISSUED: "emitida ✅",
  REJECTED: "rejeitada ❌",
  CANCELED: "cancelada",
};

/* ------------------------------ formatação ------------------------------ */

function dayMonth(date: Date | null | undefined, timezone: string): string {
  if (!date) return "—";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: timezone,
    day: "2-digit",
    month: "2-digit",
  }).format(date);
}

function dateTime(date: Date | null | undefined, timezone: string): string {
  if (!date) return "—";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: timezone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

const money = (cents: number) => formatBRL(cents / 100);

const numberLabel = (invoice: OwnerBotInvoice) =>
  invoice.number ? `nº ${invoice.number}` : "sem número";

function statusText(invoice: OwnerBotInvoice): string {
  if (invoice.cancelPending) {
    return invoice.cancelStage === "ANALYSIS"
      ? "emitida ✅ — cancelamento em análise no município"
      : "emitida ✅ — cancelamento solicitado";
  }
  return STATUS_LABEL[invoice.status];
}

function invoiceLabel(invoice: OwnerBotInvoice, timezone: string): string {
  const when = dayMonth(invoice.issuedAt ?? invoice.createdAt, timezone);
  return `${numberLabel(invoice)} · ${invoice.customerName} · ${money(invoice.totalCents)} · ${statusText(invoice)} · ${when}`;
}

function invoiceable(label: OwnerBotInvoiceable, timezone: string): string {
  return `${label.customerName} · ${label.serviceName} · ${money(label.valueCents)} · ${dayMonth(label.completedAt, timezone)}`;
}

function linesOf(items: Array<{ label: string }>): string {
  return items.map((item, index) => `${index + 1}. ${item.label}`).join("\n");
}

/* ------------------------------ entidades ------------------------------- */

/** Número da nota citado na frase ("nota 123", "nfs-e nº 45"). */
export function extractInvoiceNumber(raw: string): string | undefined {
  const match = raw.match(
    /\b(?:nota(?: fiscal)?|nfs-?e|nfse)\s*(?:numero|num|n[o°º.]?)?\s*#?(\d{1,12})\b/
  );
  return match?.[1];
}

function statusFilters(raw: string): FrontInvoiceStatus[] | undefined {
  if (/\b(rejeitadas?|com erro|erro|falharam|falhou)\b/.test(raw)) return ["REJECTED"];
  if (/\b(canceladas?)\b/.test(raw)) return ["CANCELED"];
  if (/\b(pendentes?|processando|em processamento|aguardando)\b/.test(raw))
    return ["PROCESSING", "DRAFT"];
  if (/\b(emitidas?|autorizadas?|aprovadas?)\b/.test(raw)) return ["ISSUED"];
  return undefined;
}

function matchesName(candidate: string, query: string): boolean {
  const name = normalizeName(candidate);
  const target = normalizeName(query);
  if (!name || !target) return false;
  const first = name.split(" ")[0] ?? "";
  return name.includes(target) || target.includes(name) || first === target;
}

/* --------------------------- erros e recusas ---------------------------- */

type Guarded<T> = { ok: true; value: T } | { ok: false; outcome: OwnerBotCommandOutcome };

/**
 * Recusa de regra de negócio (AppError 4xx) vira texto fixo: o bot não
 * repassa a mensagem do use case (pode conter texto do provedor). Qualquer
 * outra falha segue como exceção: efeito externo desconhecido, falha fechada.
 */
async function guarded<T>(
  run: () => Promise<T>,
  refusal: (status: number) => string
): Promise<Guarded<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof AppError && error.statusCode < 500) {
      return {
        ok: false,
        outcome: { text: `❌ ${refusal(error.statusCode)}`, sideEffectCompleted: false },
      };
    }
    throw error;
  }
}

const PANEL_HINT = "Veja a situação no painel de notas fiscais.";

const BLOCKED_TEXT: Record<InvoiceBlockReason, string> = {
  COMBO:
    "Esse atendimento é um combo. Combos são emitidos pelo painel de notas fiscais, " +
    "onde dá para conferir a tributação de cada serviço.",
  FIADO:
    "Esse atendimento foi no fiado e ainda não foi pago. Emita a nota pelo painel de notas " +
    "fiscais depois do pagamento.",
  PACKAGE:
    "Esse atendimento é de um pacote do cliente. Notas de pacote são emitidas pelo painel de " +
    "notas fiscais.",
};

const NOT_READY_TEXT: Record<Exclude<OwnerBotFiscalReadiness, { ready: true }>["reason"], string> =
  {
    DISABLED:
      "A emissão de notas está desativada ou ainda não foi configurada. " +
      "Ajuste a configuração fiscal no painel de notas fiscais.",
    MISSING_KEY:
      "A configuração fiscal está sem a chave do provedor. " +
      "Informe a chave no painel de notas fiscais antes de emitir.",
    CERTIFICATE_EXPIRED:
      "O certificado digital está vencido. Renove-o e atualize a configuração fiscal " +
      "no painel de notas fiscais antes de emitir.",
  };

/**
 * Confere a configuração fiscal ANTES de pedir confirmação: sem isso o dono
 * digitaria CONFIRMAR e só então descobriria que a emissão está desligada.
 */
async function fiscalGate(ctx: OwnerBotCommandContext): Promise<OwnerBotCommandOutcome | null> {
  const readiness = await ctx.actions.getFiscalReadiness(ctx.actor.barbershopId);
  if (readiness.ready) return null;
  return { text: `❌ ${NOT_READY_TEXT[readiness.reason]}`, sideEffectCompleted: false };
}

/* ----------------------- escolha da nota (candidatas) -------------------- */

type PickSpec = {
  commandId: string;
  /** Situações buscadas no provedor (ausente = todas). */
  statuses?: FrontInvoiceStatus[];
  /** Filtro fino sobre as candidatas (ex.: sem cancelamento pendente). */
  accepts: (invoice: OwnerBotInvoice) => boolean;
  /** Texto quando a nota escolhida já não serve para a ação. */
  unavailable: (invoice: OwnerBotInvoice) => string;
  empty: string;
};

type Picked =
  { kind: "one"; invoice: OwnerBotInvoice } | { kind: "outcome"; outcome: OwnerBotCommandOutcome };

async function pickInvoice(
  ctx: OwnerBotCommandContext,
  entities: OwnerBotEntities,
  spec: PickSpec
): Promise<Picked> {
  const shop = ctx.actor.barbershopId;
  const chosenId = typeof entities.invoiceId === "string" ? entities.invoiceId : undefined;

  if (chosenId) {
    const found = await guarded(
      () => ctx.actions.getInvoice(shop, chosenId),
      () => "Não encontrei essa nota."
    );
    if (!found.ok) return { kind: "outcome", outcome: found.outcome };
    if (!spec.accepts(found.value)) {
      return {
        kind: "outcome",
        outcome: { text: spec.unavailable(found.value), sideEffectCompleted: false },
      };
    }
    return { kind: "one", invoice: found.value };
  }

  const { items } = await ctx.actions.listInvoices(shop, {
    statuses: spec.statuses,
    limit: CANDIDATE_LIMIT,
  });
  const candidates = items.filter(spec.accepts);
  if (!candidates.length) {
    return { kind: "outcome", outcome: { text: spec.empty, sideEffectCompleted: false } };
  }

  const number = extractInvoiceNumber(entities.raw);
  const name = entities.clientName;
  let narrowed = candidates;
  if (number) narrowed = narrowed.filter((c) => c.number?.replace(/\D/g, "") === number);
  if (!number && name) {
    const byName = narrowed.filter((c) => matchesName(c.customerName, name));
    const fuzzy = byName.length
      ? undefined
      : findByName(narrowed, name, (c) => c.customerName)?.item;
    narrowed = byName.length ? byName : fuzzy ? [fuzzy] : [];
  }

  if (narrowed.length === 1) return { kind: "one", invoice: narrowed[0] };

  const missed = (number || name) && narrowed.length === 0;
  const options = missed ? candidates : narrowed;
  const visible = options.slice(0, 10);
  const intro = missed
    ? "Não encontrei essa nota. Qual destas?"
    : "Encontrei mais de uma nota. Qual delas?";
  const listed = visible.map((invoice) => ({
    id: invoice.id,
    label: invoiceLabel(invoice, ctx.timezone),
  }));
  return {
    kind: "outcome",
    outcome: {
      text: truncateMessage(`${intro}\n${linesOf(listed)}\n\nResponda com o número.`),
      list: {
        kind: "INVOICES",
        items: listed,
        resume: { mode: "ENTITY", commandId: spec.commandId, entityKey: "invoiceId" },
        operationId: ctx.operationId,
        raw: ctx.raw,
      },
      sideEffectCompleted: false,
    },
  };
}

/* ------------------------------- comandos -------------------------------- */

const invoiceList: OwnerBotCommand = {
  id: "invoice.list",
  category: "FINANCEIRO",
  risk: "READ",
  triggers: [
    new RegExp(
      `^(?!.*\\b(?:status|situacao|andamento|ja saiu|foi emitida|cade)\\b).*\\b(?:listar|lista|mostrar|mostra|ver|quais|minhas|ultimas|recentes)\\b.*\\b${FISCAL}s?\\b`
    ),
    new RegExp(
      `\\b${FISCAL}s?\\b.*\\b(?:recentes?|ultimas?|emitidas?|rejeitadas?|pendentes?|canceladas?|com erro)\\b`
    ),
    new RegExp(`^${FISCAL}s?$`),
  ],
  keywords: ["notas fiscais", "nfse", "nfs-e", "listar notas"],
  description: "Listar as notas fiscais (NFS-e) recentes",
  examples: ["listar notas fiscais", "ver minhas nfs-e recentes", "notas fiscais rejeitadas"],
  async run(ctx, entities) {
    const filter = statusFilters(entities.raw);
    const { items, summary } = await ctx.actions.listInvoices(ctx.actor.barbershopId, {
      statuses: filter,
      limit: 30,
    });
    const named = entities.clientName
      ? items.filter((invoice) => matchesName(invoice.customerName, entities.clientName as string))
      : items;
    const shown = named.slice(0, LIST_LIMIT);
    if (!shown.length) {
      return {
        text: "Não encontrei notas fiscais com esse filtro.",
        suggestions: ["emitir nota"],
      };
    }
    const listed = shown.map((invoice) => ({
      id: invoice.id,
      label: invoiceLabel(invoice, ctx.timezone),
    }));
    const lines = [
      `🧾 Notas fiscais (${shown.length}${named.length > shown.length ? ` de ${named.length}` : ""}):`,
      linesOf(listed),
      "",
      `No mês: ${summary.issuedMonthCount} emitida(s) (${money(summary.issuedMonthCents)}) · ${summary.pendingCount} em processamento · ${summary.rejectedCount} rejeitada(s).`,
      "Responda com o número para ver os detalhes.",
    ];
    return {
      text: truncateMessage(lines.join("\n")),
      list: {
        kind: "INVOICES",
        items: listed,
        resume: { mode: "ENTITY", commandId: "invoice.status", entityKey: "invoiceId" },
        operationId: ctx.operationId,
        raw: ctx.raw,
      },
    };
  },
};

const invoiceStatus: OwnerBotCommand = {
  id: "invoice.status",
  category: "FINANCEIRO",
  risk: "READ",
  triggers: [
    new RegExp(`\\b(?:status|situacao|andamento)\\b.*\\b${NOTA}\\b`),
    new RegExp(
      `\\b${NOTA}\\b.*\\b(?:foi emitida|ja saiu|saiu|emitiu|autorizada|rejeitada|aprovada|deu certo|deu erro)\\b`
    ),
    new RegExp(`\\bcade\\b.*\\b${NOTA}\\b`),
  ],
  keywords: ["status da nota", "situacao da nfse"],
  description: "Ver a situação de uma nota fiscal",
  examples: ["status da nota da Maria", "a nfs-e do João já saiu?", "cadê a nota fiscal da Ana"],
  async run(ctx, entities) {
    const picked = await pickInvoice(ctx, entities, {
      commandId: "invoice.status",
      accepts: () => true,
      unavailable: () => "Não encontrei essa nota.",
      empty: "Você ainda não tem notas fiscais emitidas pelo assistente ou pelo painel.",
    });
    if (picked.kind === "outcome") return picked.outcome;
    const invoice = picked.invoice;

    const lines = [
      `🧾 NFS-e ${numberLabel(invoice)} — ${invoice.customerName}`,
      `• Situação: ${statusText(invoice)}`,
      `• Valor: ${money(invoice.totalCents)}`,
    ];
    if (invoice.issuedAt) lines.push(`• Emitida em: ${dateTime(invoice.issuedAt, ctx.timezone)}`);
    if (invoice.status === "REJECTED" && invoice.rejectionReason) {
      lines.push(`• Motivo: ${invoice.rejectionReason.slice(0, 160)}`);
    }
    if (invoice.status === "PROCESSING" && invoice.pendingNotice) {
      lines.push(`• Aviso: ${invoice.pendingNotice.slice(0, 160)}`);
    }
    if (invoice.homologation) lines.push("⚠️ Ambiente de homologação: sem valor fiscal.");
    const suggestions =
      invoice.status === "REJECTED"
        ? ["emitir de novo a nota"]
        : invoice.status === "ISSUED"
          ? ["reenviar a nota"]
          : undefined;
    return { text: truncateMessage(lines.join("\n")), suggestions };
  },
};

const invoiceIssue: OwnerBotCommand = {
  id: "invoice.issue",
  category: "FINANCEIRO",
  risk: "SENSITIVE",
  triggers: [
    new RegExp(`^(?!.*\\b${AGAIN}\\b).*\\b(?:emitir|emita|emite|gerar|gere)\\b.*\\b${NOTA}\\b`),
    new RegExp(`^(?!.*\\b${AGAIN}\\b).*\\b(?:fazer|faca|lancar)\\b.*\\b${FISCAL}\\b`),
  ],
  keywords: ["emitir nota fiscal", "emitir nfse", "gerar nota"],
  description: "Emitir NFS-e de um atendimento concluído (consumidor final)",
  examples: ["emitir nota da Maria", "emitir nfs-e do último atendimento", "gerar nota fiscal"],
  async run(ctx, entities) {
    const shop = ctx.actor.barbershopId;
    const notReady = await fiscalGate(ctx);
    if (notReady) return notReady;
    const chosenId =
      typeof entities.appointmentId === "string" ? entities.appointmentId : undefined;

    let target: OwnerBotInvoiceable | null = null;
    if (chosenId) {
      target = await ctx.actions.getInvoiceable(shop, chosenId);
      if (!target) {
        return {
          text: "❌ Não encontrei esse atendimento concluído para emitir a nota.",
          sideEffectCompleted: false,
        };
      }
    } else {
      const name = entities.clientName;
      // Com o cliente citado a busca é ampla (até 12 meses); sem nome, só os recentes.
      const windowDays = name ? INVOICEABLE_MAX_WINDOW_DAYS : INVOICEABLE_WINDOW_DAYS;
      const all = await ctx.actions.listInvoiceable(shop, CANDIDATE_LIMIT, windowDays);
      const scoped = name ? all.filter((a) => matchesName(a.customerName, name)) : all;
      const open = scoped.filter((a) => !a.invoiced && !a.blocked);

      if (!open.length) {
        const blocked = scoped.find((a) => a.blocked && !a.invoiced);
        if (blocked?.blocked) {
          return { text: BLOCKED_TEXT[blocked.blocked], sideEffectCompleted: false };
        }
        return {
          text: name
            ? `Não encontrei atendimento concluído de ${name} sem nota nos últimos 12 meses.`
            : `Não há atendimentos concluídos sem nota fiscal nos últimos ${INVOICEABLE_WINDOW_DAYS} dias. ` +
              "Para um atendimento mais antigo, diga o cliente: “emitir nota da Maria”.",
          sideEffectCompleted: false,
        };
      }
      if (open.length > 1) {
        const listed = open.slice(0, 10).map((a) => ({
          id: a.id,
          label: invoiceable(a, ctx.timezone),
        }));
        return {
          text: truncateMessage(
            `Qual atendimento recebe a nota?\n${linesOf(listed)}\n\nResponda com o número.`
          ),
          list: {
            // A candidata é o atendimento (ainda não há nota): ver kind APPOINTMENTS.
            kind: "APPOINTMENTS",
            items: listed,
            resume: { mode: "ENTITY", commandId: "invoice.issue", entityKey: "appointmentId" },
            operationId: ctx.operationId,
            raw: ctx.raw,
          },
          sideEffectCompleted: false,
        };
      }
      target = open[0];
    }

    if (target.invoiced) {
      return {
        text: "❌ Esse atendimento já tem nota fiscal. Use “status da nota” ou “reenviar a nota”.",
        sideEffectCompleted: false,
      };
    }
    if (target.blocked) {
      return { text: `❌ ${BLOCKED_TEXT[target.blocked]}`, sideEffectCompleted: false };
    }

    const summary = writeSummary("Emitir NFS-e", target.customerName, [
      `Serviço: ${target.serviceName}`,
      `Valor: ${money(target.valueCents)}`,
      "Tomador: consumidor final (sem CPF/CNPJ)",
      `Atendimento de ${dayMonth(target.completedAt, ctx.timezone)}`,
    ]);
    if (!ctx.confirmed) {
      return {
        text:
          `${summary}\n\n⚠️ Emitir nota fiscal é um ato fiscal.\n` +
          "Para confirmar, digite CONFIRMAR.",
        confirmation: { summary, strong: true },
      };
    }

    const key = ctx.operationId ? `ownerbot:invoice-issue:${ctx.operationId}` : undefined;
    const appointmentId = target.id;
    const result = await guarded(
      () =>
        ctx.actions.issueInvoice(
          appointmentId,
          ctx.actor,
          key ?? `ownerbot:invoice-issue:${appointmentId}:${ctx.now.getTime()}`
        ),
      (status) =>
        status === 409
          ? "Não consegui emitir: o atendimento já tem nota ou precisa ser emitido pelo painel."
          : `Não consegui emitir a nota agora. ${PANEL_HINT}`
    );
    if (!result.ok) return result.outcome;

    const invoice = result.value;
    const notice = invoice.homologation ? "\n⚠️ Ambiente de homologação: sem valor fiscal." : "";
    const text =
      invoice.status === "ISSUED"
        ? `✅ NFS-e ${numberLabel(invoice)} emitida para ${invoice.customerName} (${money(invoice.totalCents)}).${notice}`
        : `✅ Pedido de emissão enviado para ${invoice.customerName} (${money(invoice.totalCents)}). ` +
          `A prefeitura pode levar alguns minutos: pergunte “status da nota de ${invoice.customerName}”.${notice}`;
    return {
      text,
      affectedIds: [invoice.id],
      suggestions: ["reenviar a nota"],
      sideEffectCompleted: true,
    };
  },
};

const invoiceCancel: OwnerBotCommand = {
  id: "invoice.cancel",
  category: "FINANCEIRO",
  risk: "SENSITIVE",
  triggers: [
    new RegExp(`\\b(?:cancelar|cancele|cancela|anular|anule)\\b.*\\b${NOTA}\\b`),
    new RegExp(`\\b${NOTA}\\b.*\\b(?:cancelar|cancele|cancelada|anular|anulada)\\b`),
  ],
  keywords: ["cancelar nota fiscal", "cancelar nfse", "anular nota"],
  description: "Cancelar uma nota fiscal emitida (NFS-e)",
  examples: ["cancelar a nota da Maria", "cancelar nfs-e", "anular nota fiscal do João"],
  async run(ctx, entities) {
    const picked = await pickInvoice(ctx, entities, {
      commandId: "invoice.cancel",
      statuses: ["ISSUED"],
      accepts: (invoice) => invoice.status === "ISSUED" && !invoice.cancelPending,
      unavailable: (invoice) =>
        invoice.status === "CANCELED"
          ? "Essa nota já está cancelada."
          : invoice.cancelPending
            ? "Essa nota já tem um cancelamento em andamento no município."
            : `Só dá para cancelar nota emitida. Esta nota está ${statusText(invoice)}.`,
      empty: "Não há notas emitidas disponíveis para cancelar.",
    });
    if (picked.kind === "outcome") return picked.outcome;
    const invoice = picked.invoice;

    const reason = typeof entities.reason === "string" ? entities.reason.trim() : "";
    const header = `Cancelar a NFS-e ${numberLabel(invoice)} de ${invoice.customerName} (${money(invoice.totalCents)})`;
    const rule = `${CANCEL_REASON_MIN} a ${CANCEL_REASON_MAX} caracteres`;

    const parsed = cancelInvoiceSchema.safeParse({ reason });
    if (!parsed.success) {
      const tried = reason.length > 0;
      const problem = tried
        ? reason.length < CANCEL_REASON_MIN
          ? `O motivo ficou curto (${reason.length}). `
          : "O motivo ficou longo demais. "
        : "";
      const prompt = `Qual o motivo do cancelamento? (${rule})`;
      return {
        text: `${tried ? "" : `${header}.\n`}${problem}${prompt}`,
        flow: {
          kind: "COMMAND",
          commandId: "invoice.cancel",
          step: "FIELD",
          entities: { invoiceId: invoice.id },
          field: { key: "reason", prompt, input: "TEXT", maxLength: CANCEL_REASON_MAX },
        },
        sideEffectCompleted: false,
      };
    }

    const summary = writeSummary(
      "Cancelar NFS-e",
      `${numberLabel(invoice)} de ${invoice.customerName}`,
      [`Valor: ${money(invoice.totalCents)}`, `Motivo: ${parsed.data.reason}`]
    );
    if (!ctx.confirmed) {
      return {
        text:
          `${summary}\n\n⚠️ Cancelamento de nota fiscal é um ato fiscal e pode depender da prefeitura.\n` +
          "Para confirmar, digite CONFIRMAR.",
        confirmation: { summary, strong: true },
      };
    }

    const result = await guarded(
      () => ctx.actions.cancelInvoice(invoice.id, parsed.data.reason, ctx.actor),
      (status) =>
        status === 422
          ? `O provedor recusou o cancelamento. ${PANEL_HINT}`
          : `Não consegui cancelar a nota agora. ${PANEL_HINT}`
    );
    if (!result.ok) return result.outcome;

    const done = result.value;
    return {
      text: done.cancelPending
        ? `✅ Pedido de cancelamento da NFS-e ${numberLabel(done)} enviado. A nota segue válida até a prefeitura decidir.`
        : `✅ NFS-e ${numberLabel(done)} de ${done.customerName} cancelada.`,
      affectedIds: [done.id],
      sideEffectCompleted: true,
    };
  },
};

const invoiceReissue: OwnerBotCommand = {
  id: "invoice.reissue",
  category: "FINANCEIRO",
  risk: "WRITE",
  triggers: [
    new RegExp(
      `\\b(?:reemitir|reemita|reemite|reemissao)\\b(?:.*\\b${NOTA}\\b(?:.*\\b${AGAIN}\\b)?)?`
    ),
    new RegExp(
      `\\b(?:emitir|emita|emite|gerar|gere|fazer|faca|refazer|refaca)\\b.*\\b${NOTA}\\b.*\\b${AGAIN}\\b`
    ),
    new RegExp(
      `\\b(?:emitir|emita|emite|gerar|gere|fazer|faca|refazer|refaca)\\b.*\\b${AGAIN}\\b.*\\b${NOTA}\\b`
    ),
    new RegExp(`\\b(?:refazer|refaca)\\b.*\\b${NOTA}\\b`),
  ],
  keywords: ["reemitir nota", "emitir de novo", "nota rejeitada"],
  description: "Reemitir uma nota rejeitada ou com erro",
  examples: [
    "emitir de novo a nota da Maria",
    "reemitir nota rejeitada",
    "emitir a nota novamente",
  ],
  async run(ctx, entities) {
    const notReady = await fiscalGate(ctx);
    if (notReady) return notReady;
    const picked = await pickInvoice(ctx, entities, {
      commandId: "invoice.reissue",
      statuses: ["REJECTED", "DRAFT"],
      accepts: (invoice) => invoice.status === "REJECTED" || invoice.status === "DRAFT",
      unavailable: (invoice) =>
        invoice.status === "PROCESSING"
          ? "Essa nota ainda está em processamento. Aguarde e consulte o status."
          : `Só dá para reemitir nota rejeitada ou pendente. Esta nota está ${statusText(invoice)}.`,
      empty: "Não há notas rejeitadas ou pendentes para reemitir.",
    });
    if (picked.kind === "outcome") return picked.outcome;
    const invoice = picked.invoice;

    const summary = writeSummary(
      "Reemitir NFS-e",
      `${numberLabel(invoice)} de ${invoice.customerName}`,
      [`Valor: ${money(invoice.totalCents)}`]
    );
    if (!ctx.confirmed) {
      return {
        text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
        confirmation: { summary },
      };
    }

    const result = await guarded(
      () => ctx.actions.reissueInvoice(invoice.id, ctx.actor),
      () => `Não consegui reemitir a nota agora. ${PANEL_HINT}`
    );
    if (!result.ok) return result.outcome;
    const done = result.value;
    return {
      text:
        done.status === "ISSUED"
          ? `✅ NFS-e ${numberLabel(done)} emitida para ${done.customerName}.`
          : `✅ Reemissão enviada para ${done.customerName}. Pergunte “status da nota de ${done.customerName}” em instantes.`,
      affectedIds: [done.id],
      sideEffectCompleted: true,
    };
  },
};

const invoiceResend: OwnerBotCommand = {
  id: "invoice.resend",
  category: "FINANCEIRO",
  risk: "WRITE",
  triggers: [
    new RegExp(
      `\\b(?:reenviar|reenvie|reenvia|mandar|manda|mande|enviar|envie|envia|encaminhar|encaminhe)\\b.*\\b${NOTA}\\b`
    ),
    new RegExp(`\\b(?:segunda via|2a via|2 via)\\b.*\\b${NOTA}\\b`),
  ],
  keywords: ["reenviar nota", "mandar nfse"],
  description: "Reenviar uma nota fiscal emitida ao cliente (WhatsApp ou e-mail)",
  examples: [
    "reenviar a nota da Maria",
    "mandar nota fiscal para o João",
    "enviar a nfs-e por whatsapp",
  ],
  async run(ctx, entities) {
    const picked = await pickInvoice(ctx, entities, {
      commandId: "invoice.resend",
      statuses: ["ISSUED"],
      accepts: (invoice) => invoice.status === "ISSUED",
      unavailable: (invoice) =>
        `Só notas emitidas podem ser reenviadas. Esta nota está ${statusText(invoice)}.`,
      empty: "Não há notas emitidas para reenviar.",
    });
    if (picked.kind === "outcome") return picked.outcome;
    const invoice = picked.invoice;

    const channel: OwnerBotResendChannel = /\be-?mail\b/.test(entities.raw) ? "EMAIL" : "WHATSAPP";
    let to: string | undefined;
    let destination: string;
    if (channel === "EMAIL") {
      if (!invoice.hasCustomerEmail) {
        return {
          text: "❌ Essa nota não tem e-mail do cliente. Reenvie pelo WhatsApp ou pelo painel.",
          sideEffectCompleted: false,
        };
      }
      destination = "o e-mail cadastrado na nota";
    } else {
      const typed = typeof entities.phone === "string" ? entities.phone : undefined;
      const normalized = typed ? normalizeBrazilPhone(typed) : null;
      if (typed && !normalized) {
        return {
          text: "❌ Não entendi esse telefone. Confira o número com DDD.",
          sideEffectCompleted: false,
        };
      }
      const phone = normalized ?? invoice.customerPhone;
      if (!phone) {
        return {
          text: "❌ Não há telefone para essa nota. Informe o número com DDD, por exemplo: “reenviar a nota para 11 91234-5678”.",
          sideEffectCompleted: false,
        };
      }
      to = normalized ?? undefined;
      destination = `WhatsApp ${maskPhone(phone)}`;
    }

    const summary = writeSummary(
      "Reenviar NFS-e",
      `${numberLabel(invoice)} de ${invoice.customerName}`,
      [`Canal: ${destination}`]
    );
    if (!ctx.confirmed) {
      return {
        text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
        confirmation: { summary },
      };
    }

    const result = await guarded(
      () => ctx.actions.resendInvoice(invoice.id, channel, ctx.actor, to),
      (status) =>
        status === 429
          ? "Limite de reenvios dessa nota atingido por enquanto. Tente mais tarde."
          : `Não consegui reenviar a nota agora. ${PANEL_HINT}`
    );
    if (!result.ok) return result.outcome;
    return {
      text: `✅ NFS-e ${numberLabel(invoice)} reenviada para ${invoice.customerName} (${destination}).`,
      affectedIds: [invoice.id],
      sideEffectCompleted: true,
    };
  },
};

export const invoiceCommands: OwnerBotCommand[] = [
  invoiceList,
  invoiceStatus,
  invoiceIssue,
  invoiceCancel,
  invoiceReissue,
  invoiceResend,
];
