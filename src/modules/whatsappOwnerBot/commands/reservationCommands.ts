import type { ReservationPaymentMethod } from "@/modules/productReservations/productReservationSchemas";
import { sanitizeCustomerName } from "@/modules/productReservations/reservationNotify";
import { formatBRL } from "./money";
import { normalizeName } from "./helpers";
import { reservationCreateCommand } from "./reservationCreateCommand";
import type {
  OwnerBotCommand,
  OwnerBotCommandContext,
  OwnerBotCommandOutcome,
  OwnerBotEntities,
} from "./types";
import type { OwnerBotReservation } from "../ownerBotActions";

/**
 * Reservas de produto pelo WhatsApp: ver, criar, marcar retirada e cancelar.
 * Toda mudança passa pelo use case do painel, que avisa as telas em tempo real.
 */

const MAX_ITEMS = 10;

/** Palavras do próprio pedido; o que sobra é o nome do cliente ou do produto. */
const COMMAND_WORDS = new Set(
  (
    "retirou retirada retirado retirar entreguei entregue entregar levou buscou marcar marque marca " +
    "confirmar confirma dar baixa como cancelar cancela cancele reserva reservas " +
    "de da do das dos a o as os um uma que ja foi pra para produto produtos cliente " +
    "no na em pagou pix dinheiro credito debito cartao"
  ).split(" ")
);

const PAYMENT_OPTIONS: { id: ReservationPaymentMethod; label: string; pattern: RegExp }[] = [
  { id: "pix", label: "Pix", pattern: /\bpix\b/ },
  { id: "cash", label: "Dinheiro", pattern: /\bdinheiro\b/ },
  { id: "credit_card", label: "Cartão de crédito", pattern: /\bcredito\b/ },
  { id: "debit_card", label: "Cartão de débito", pattern: /\bdebito\b/ },
];

function paymentFrom(entities: OwnerBotEntities) {
  const chosen = entities.reservationPayment;
  if (typeof chosen === "string") return PAYMENT_OPTIONS.find((o) => o.id === chosen);
  const text = normalizeName(entities.raw);
  return PAYMENT_OPTIONS.find((o) => o.pattern.test(text));
}

function targetQuery(raw: string): string[] {
  return normalizeName(raw)
    .replace(/[^a-z0-9 ]/g, " ")
    .split(" ")
    .filter((word) => word && !COMMAND_WORDS.has(word));
}

function itemLabel(item: OwnerBotReservation): string {
  return `${item.quantity}× ${item.productName} — ${sanitizeCustomerName(item.customerName)}`;
}

function dayMonthTime(value: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(value);
}

function line(item: OwnerBotReservation, index: number, ctx: OwnerBotCommandContext): string {
  const deadline =
    item.expiresAt.getTime() < ctx.now.getTime()
      ? "prazo vencido"
      : `retirar até ${dayMonthTime(item.expiresAt, ctx.timezone)}`;
  return `${index + 1}. ${itemLabel(item)}\n   ${formatBRL(item.quantity * item.unitPrice)} · ${deadline}`;
}

/** Lista numerada: responder o número executa `commandId` na reserva escolhida. */
function pickList(
  items: OwnerBotReservation[],
  commandId: "reservation.pickup" | "reservation.cancel",
  header: string,
  footer: string,
  ctx: OwnerBotCommandContext
): OwnerBotCommandOutcome {
  const shown = items.slice(0, MAX_ITEMS);
  const rest = items.length - shown.length;
  return {
    text: [
      header,
      ...shown.map((item, index) => line(item, index, ctx)),
      ...(rest > 0 ? [`E mais ${rest}. Veja todas no painel, em Produtos.`] : []),
      "",
      footer,
    ].join("\n"),
    list: {
      kind: "PRODUCTS",
      items: shown.map((item) => ({ id: item.id, label: itemLabel(item) })),
      resume: { mode: "ENTITY", commandId, entityKey: "reservationId" },
    },
  };
}

async function openReservations(ctx: OwnerBotCommandContext): Promise<OwnerBotReservation[]> {
  const items = await ctx.actions.listReservations(ctx.actor.barbershopId, "RESERVED");
  return [...items].sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime());
}

async function finalize(
  ctx: OwnerBotCommandContext,
  entities: OwnerBotEntities,
  status: "PICKED_UP" | "CANCELED"
): Promise<OwnerBotCommandOutcome> {
  const pickup = status === "PICKED_UP";
  const commandId = pickup ? "reservation.pickup" : "reservation.cancel";
  const open = await openReservations(ctx);
  const chosenId = typeof entities.reservationId === "string" ? entities.reservationId : undefined;
  const words = chosenId ? [] : targetQuery(entities.raw);

  if (!open.length) {
    return { text: "Não há nenhuma reserva aguardando retirada." };
  }

  const matches = chosenId
    ? open.filter((item) => item.id === chosenId)
    : open.filter((item) => {
        const haystack = normalizeName(`${item.customerName} ${item.productName}`);
        return words.every((word) => haystack.includes(word));
      });

  if (chosenId && !matches.length) {
    return { text: "Essa reserva já foi finalizada. Envie \"reservas\" para ver as abertas." };
  }

  if (matches.length !== 1) {
    return pickList(
      matches.length ? matches : open,
      commandId,
      matches.length
        ? pickup
          ? "Qual reserva foi retirada?"
          : "Qual reserva cancelar?"
        : "Não achei essa reserva. Estas estão abertas:",
      "Responda com o número.",
      ctx
    );
  }

  const [target] = matches;
  // Fixa a escolha: a confirmação vale só para esta reserva.
  entities.reservationId = target.id;
  const action = pickup ? "Marcar retirada" : "Cancelar reserva";
  const description = `${action}: ${target.quantity}× ${target.productName}`;
  const customer = sanitizeCustomerName(target.customerName);
  const total = formatBRL(target.quantity * target.unitPrice);

  const payment = pickup ? paymentFrom(entities) : undefined;
  if (pickup && !payment) {
    return {
      text: [
        `Como ${customer} pagou ${total}?`,
        ...PAYMENT_OPTIONS.map((option, index) => `${index + 1}. ${option.label}`),
        "",
        "Responda com o número.",
      ].join("\n"),
      list: {
        kind: "RESERVATIONS",
        items: PAYMENT_OPTIONS.map(({ id, label }) => ({ id, label })),
        resume: { mode: "ENTITY", commandId, entityKey: "reservationPayment" },
        entities: { ...entities },
      },
    };
  }

  if (!ctx.confirmed) {
    return {
      text: "",
      confirmation: {
        summary: `${description} — ${customer}${payment ? ` (${payment.label})` : ""}`,
        registro: payment ? `${description} — ${payment.label}` : description,
        valor: total,
        destinatario: customer,
      },
    };
  }

  await ctx.actions.finalizeReservation(
    ctx.actor.barbershopId,
    target.id,
    status,
    payment && { userId: ctx.actor.userId, role: ctx.actor.role, paymentMethod: payment.id }
  );
  return {
    text: pickup
      ? `✅ Retirada e venda registradas: ${itemLabel(target)} — ${total} (${payment!.label}).`
      : `❌ Reserva cancelada: ${itemLabel(target)}.`,
    affectedIds: [target.id],
    suggestions: ["reservas"],
  };
}

export const reservationCommands: OwnerBotCommand[] = [
  {
    id: "reservation.list",
    category: "ESTOQUE",
    risk: "READ",
    triggers: [
      /^(ver |listar |mostrar )?(as )?(reservas?|reservados)( de produtos?| abertas| pendentes)?[?!.]*$/,
      /\b(produtos? reservad[oa]s?|reservas? de produtos?|o que (esta|foi) reservado|quem reservou)\b/,
    ],
    keywords: ["reservas", "reservados"],
    description: "Produtos reservados",
    examples: ["reservas", "quem reservou"],
    async run(ctx) {
      const open = await openReservations(ctx);
      if (!open.length) {
        return {
          text: "Nenhum produto aguardando retirada. 👍",
          suggestions: ["retiradas"],
        };
      }
      return pickList(
        open,
        "reservation.pickup",
        `📦 Aguardando retirada (${open.length}):`,
        "Responda o número quando o cliente levar.\nDesistiu? Envie \"cancelar reserva\" e o nome.",
        ctx
      );
    },
  },

  {
    id: "reservation.picked",
    category: "ESTOQUE",
    risk: "READ",
    triggers: [
      /^(ver |listar |mostrar )?(as |os )?(retiradas|retirados)( de produtos?)?[?!.]*$/,
      /\b(produtos? retirad[oa]s|reservas? retiradas?)\b/,
    ],
    keywords: ["retiradas", "retirados"],
    description: "Reservas já retiradas",
    examples: ["retiradas", "produtos retirados"],
    async run(ctx) {
      const picked = await ctx.actions.listReservations(ctx.actor.barbershopId, "PICKED_UP");
      if (!picked.length) {
        return { text: "Nenhuma reserva retirada ainda.", suggestions: ["reservas"] };
      }
      const lines = picked
        .slice(0, MAX_ITEMS)
        .map(
          (item, index) =>
            `${index + 1}. ${itemLabel(item)} (${dayMonthTime(item.updatedAt, ctx.timezone)})`
        );
      return {
        text: ["✅ Últimas retiradas:", ...lines].join("\n"),
        suggestions: ["reservas"],
      };
    },
  },

  {
    id: "reservation.pickup",
    category: "ESTOQUE",
    risk: "WRITE",
    triggers: [
      /\b(retirou|buscou)\b/,
      /^(entreguei|entregue|retirada|retirado)\b(?!s)/,
      /\b(marcar|marque|confirmar|dar)\b.*\bretirad[ao]\b/,
      /\bentreguei (a |o )?(reserva|produto)\b/,
    ],
    keywords: ["retirou"],
    description: "Marcar reserva como retirada",
    examples: ["retirou Maria", "entreguei a reserva da Maria"],
    run: (ctx, entities) => finalize(ctx, entities, "PICKED_UP"),
  },

  {
    id: "reservation.cancel",
    category: "ESTOQUE",
    risk: "WRITE",
    triggers: [/\b(cancelar|cancela|cancele) (a |uma )?reserva( de produto)?\b/],
    keywords: [],
    description: "Cancelar reserva de produto",
    examples: ["cancelar reserva Maria"],
    run: (ctx, entities) => finalize(ctx, entities, "CANCELED"),
  },
  reservationCreateCommand,
];
