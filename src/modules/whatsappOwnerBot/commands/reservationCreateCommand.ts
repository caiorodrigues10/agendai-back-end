import { RESERVATION_MAX_QUANTITY } from "@/modules/productReservations/reservationRules";
import { sanitizeCustomerName } from "@/modules/productReservations/reservationNotify";
import { formatBRL } from "./money";
import { normalizeName } from "./helpers";
import type {
  OwnerBotCommand,
  OwnerBotCommandContext,
  OwnerBotCommandOutcome,
  OwnerBotEntities,
} from "./types";

/**
 * O dono separa um produto para um cliente: "separar 2 pomada para Maria".
 * Passa pelo mesmo use case da página pública (estoque, prazo, limite e avisos).
 */

const MAX_ITEMS = 10;
const NUMBER_WORDS: Record<string, number> = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5,
  seis: 6, sete: 7, oito: 8, nove: 9, dez: 10,
};
const FILLER = new Set(
  "o a os as de da do das dos produto produtos unidade unidades un cliente whatsapp zap numero".split(" ")
);
const NOT_A_PRODUCT =
  "(?!.*\\b(horario|hora|agendamento|agenda|vaga|mesa|fila)\\b)(?!.*\\bas \\d)";
const VERBS = "(separar|separa|separe|reservar|reserve|guardar|guarda|guarde)";

const words = (text: string) => text.split(" ").filter((w) => w && !FILLER.has(w));
const capitalize = (name: string) => name.replace(/(^|\s)([a-z])/g, (_, a, b) => a + b.toUpperCase());
/** O cadastro guarda com 55; a reserva usa só DDD + número. */
const localPhone = (value: string) => {
  const digits = value.replace(/\D/g, "");
  return digits.length > 11 && digits.startsWith("55") ? digits.slice(2) : digits;
};

export function parseReservationRequest(raw: string) {
  const text = normalizeName(raw)
    // telefone (com ou sem +55) não faz parte do nome
    .replace(/(\+?55\s*)?\(?\d{2}\)?[\s.-]*\d{4,5}[\s.-]?\d{4}/g, " ")
    .replace(/[^a-z0-9/ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(new RegExp(`^((quero|preciso|pode|favor) )?(${VERBS}|reserva|(nova|criar|fazer) reserva)\\b`), "")
    .trim();
  const parts = text.split(/(?:^| )(?:para|pra|pro|p\/)(?= |$)/);
  const name = parts.length > 1 ? words(parts.pop()!.trim()).join(" ") : "";
  const tokens = words(parts.join(" para ").trim());
  let quantity = 1;
  const first = tokens[0]?.replace(/x$/, "") ?? "";
  if (/^\d{1,3}$/.test(first) || NUMBER_WORDS[first]) {
    quantity = NUMBER_WORDS[first] ?? Number(first);
    tokens.shift();
    if (tokens[0] === "x") tokens.shift();
  }
  return { quantity, product: words(tokens.join(" ")).join(" "), name };
}

function ask(
  text: string,
  field: "clientName" | "phone",
  entities: OwnerBotEntities
): OwnerBotCommandOutcome {
  return {
    text,
    flow: {
      kind: "COMMAND",
      step: "FIELD",
      commandId: "reservation.create",
      pendingField: field,
      prompt: text,
      entities: { ...entities },
    },
    suggestions: [],
  };
}

function choose(
  header: string,
  kind: "PRODUCTS" | "CLIENTS",
  entityKey: "reservationProductId" | "reservationClientId",
  items: { id: string; label: string }[],
  entities: OwnerBotEntities
): OwnerBotCommandOutcome {
  const shown = items.slice(0, MAX_ITEMS);
  return {
    text: [header, ...shown.map((i, n) => `${n + 1}. ${i.label}`), "", "Responda com o número."].join("\n"),
    list: {
      kind,
      items: shown,
      resume: { mode: "ENTITY", commandId: "reservation.create", entityKey },
      entities: { ...entities },
    },
  };
}

async function run(
  ctx: OwnerBotCommandContext,
  entities: OwnerBotEntities
): Promise<OwnerBotCommandOutcome> {
  const { barbershopId } = ctx.actor;
  // Lê o pedido só na primeira passada: depois `raw` pode ser apenas "1".
  if (typeof entities.reservationQuery !== "string") {
    const parsed = parseReservationRequest(entities.raw);
    entities.reservationQuery = parsed.product;
    entities.reservationQuantity = parsed.quantity;
    entities.reservationName = parsed.name;
  }
  const quantity = entities.reservationQuantity as number;
  if (quantity < 1 || quantity > RESERVATION_MAX_QUANTITY) {
    return { text: `A quantidade deve ser de 1 a ${RESERVATION_MAX_QUANTITY} por reserva.` };
  }

  const products = await ctx.actions.listReservableProducts(barbershopId);
  if (!products.length) return { text: "Não há produto ativo à venda para reservar." };

  const matching = (query: string) => {
    const wanted = words(query);
    if (!wanted.length) return [];
    const exact = products.filter((p) => words(normalizeName(p.name)).join(" ") === wanted.join(" "));
    return exact.length ? exact : products.filter((p) => wanted.every((w) => normalizeName(p.name).includes(w)));
  };

  let query = entities.reservationQuery as string;
  let name = entities.reservationName as string;
  // "óleo para barba", sem cliente: o "para" faz parte do nome do produto.
  if (name && matching(`${query} para ${name}`).length) {
    query = `${query} para ${name}`;
    name = "";
    entities.reservationQuery = query;
    entities.reservationName = "";
  }

  const chosenId = entities.reservationProductId;
  const found = typeof chosenId === "string" ? products.filter((p) => p.id === chosenId) : matching(query);
  if (found.length !== 1) {
    return choose(
      found.length ? "Qual produto?" : query ? "Não achei esse produto. Qual destes?" : "Qual produto separar?",
      "PRODUCTS",
      "reservationProductId",
      (found.length ? found : products).map((p) => ({ id: p.id, label: `${p.name} — ${formatBRL(p.price)}` })),
      entities
    );
  }
  const [product] = found;
  entities.reservationProductId = product.id;
  if (product.available !== null && product.available < quantity) {
    return {
      text: product.available > 0
        ? `Estoque insuficiente: há ${product.available} de ${product.name} disponível.`
        : `${product.name} está sem estoque disponível.`,
    };
  }

  // Resposta do dono à pergunta do nome tem prioridade sobre o que veio na frase.
  if (entities.collectedFields?.includes("clientName")) name = normalizeName(entities.clientName ?? "");
  let customerName = capitalize(name);
  let phone = entities.phone ? localPhone(entities.phone) : "";

  const clientId = entities.reservationClientId;
  if (!customerName && !clientId) {
    return ask(`Para quem é a reserva de ${product.name}? (nome)`, "clientName", entities);
  }

  if (!phone) {
    const clients = await ctx.actions.listClients(barbershopId, {
      search: typeof clientId === "string" ? (entities.reservationClientName as string) : customerName,
      limit: 20,
    });
    const withPhone = clients.filter((c) => c.whatsapp);
    const exact = withPhone.filter((c) => normalizeName(c.name) === name);
    const candidates =
      typeof clientId === "string"
        ? withPhone.filter((c) => c.id === clientId)
        : exact.length === 1
          ? exact
          : withPhone;
    if (candidates.length > 1) {
      entities.reservationClientName = customerName;
      return choose(
        "Qual cliente?",
        "CLIENTS",
        "reservationClientId",
        candidates.map((c) => ({ id: c.id, label: `${c.name} (final ${c.whatsapp!.slice(-4)})` })),
        entities
      );
    }
    if (!candidates.length) {
      return ask(`Qual o WhatsApp de ${customerName}? (DDD + número)`, "phone", entities);
    }
    customerName = candidates[0].name;
    phone = localPhone(candidates[0].whatsapp!);
  }

  const total = formatBRL(product.price * quantity);
  const description = `Reservar ${quantity}× ${product.name}`;
  const customer = sanitizeCustomerName(customerName);
  if (!ctx.confirmed) {
    return {
      text: "",
      confirmation: {
        summary: `${description} — ${customer} (final ${phone.slice(-4)})`,
        registro: description,
        valor: total,
        destinatario: customer,
      },
    };
  }

  const reservation = await ctx.actions.createReservation(barbershopId, product.id, {
    customerName,
    whatsapp: phone,
    quantity,
  });
  if (!reservation) {
    return { text: `${customer} já atingiu o limite de reservas abertas. Retire ou cancele uma antes.` };
  }
  const until = new Intl.DateTimeFormat("pt-BR", {
    timeZone: ctx.timezone,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(reservation.expiresAt);
  return {
    text: `✅ Reservado: ${quantity}× ${product.name} para ${customer} — ${total}.\nRetirar até ${until}.`,
    affectedIds: [reservation.id],
    suggestions: ["reservas"],
  };
}

export const reservationCreateCommand: OwnerBotCommand = {
  id: "reservation.create",
  category: "ESTOQUE",
  risk: "WRITE",
  triggers: [
    new RegExp(`^((quero|preciso|pode|favor) )?${VERBS}\\b(?!\\s+(um |uma |o |a )?(corte|servico|atendimento|consulta)\\b)${NOT_A_PRODUCT}`),
    new RegExp(`^(nova|criar|fazer) reserva\\b${NOT_A_PRODUCT}`),
    new RegExp(`^reserva\\b${NOT_A_PRODUCT}.* (para|pra|pro) `),
  ],
  keywords: ["separar"],
  description: "Separar um produto para um cliente",
  examples: ["separar 2 pomada para Maria", "separar produto"],
  run,
};
