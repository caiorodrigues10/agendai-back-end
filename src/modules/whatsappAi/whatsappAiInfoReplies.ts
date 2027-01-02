import { normalizeAiText } from "./whatsappAiIntent";
import { formatAiPrice } from "./whatsappAiResponses";
import type {
  AiComboInfo,
  AiInvoiceInfo,
  AiLoyaltyInfo,
  AiOffersInfo,
  AiPixInfo,
  AiProductInfo,
  AiPromotionInfo,
  AiQueueInfo,
  AiUpcomingAppointment,
} from "./whatsappAiInfo";

/**
 * Respostas do atendente de IA para cancelamento/remarcação (handoff humano),
 * nota fiscal, Pix, promoções, fila, fidelidade e produtos.
 *
 * Funções puras: recebem os dados já consultados e só montam o texto, sempre
 * sem inventar nada que o salão não cadastrou.
 */

const WEEKDAY_SHORT = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const MAX_PRODUCTS_IN_REPLY = 8;
const NO_ATTENDANT_HINT = 'Se preferir falar com uma pessoa, responda "atendente".';

function ptDate(iso: string): string {
  const [, month, day] = iso.split("-");
  return `${day}/${month}`;
}

function ptTime(value: string): string {
  const [h, m] = value.split(":");
  return !m || m === "00" ? `${Number(h)}h` : `${Number(h)}h${m}`;
}

function minutesToTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, "0")}`;
}

function dateTimeInZone(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("pt-BR", {
    timeZone: timezone,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")}/${get("month")} às ${get("hour")}h${get("minute") === "00" ? "" : get("minute")}`;
}

function dateInZone(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: timezone,
    day: "2-digit",
    month: "2-digit",
  }).format(date);
}

// ─── Cancelar / remarcar → atendente ─────────────────────────────────────────

function appointmentLines(upcoming: AiUpcomingAppointment[]): string {
  if (upcoming.length === 0) return "";
  const lines = upcoming.map(
    (item) =>
      `📅 ${ptDate(item.date)} às ${ptTime(item.time)}${item.serviceName ? ` — ${item.serviceName}` : ""}`
  );
  return `\n\nSeus próximos horários:\n${lines.join("\n")}`;
}

export function cancelHandoffReply(salonName: string, upcoming: AiUpcomingAppointment[]): string {
  const ask =
    upcoming.length > 1
      ? "\n\nMe diga qual deles você quer cancelar."
      : upcoming.length === 0
        ? "\n\nMe diga o serviço e o dia/horário que você quer cancelar."
        : "";
  return `Entendi, você quer cancelar. Vou encaminhar para um atendente do ${salonName}, que confirma o cancelamento e te responde por aqui. 💬${appointmentLines(upcoming)}${ask}`;
}

export function rescheduleHandoffReply(
  salonName: string,
  upcoming: AiUpcomingAppointment[]
): string {
  const ask =
    upcoming.length > 1
      ? "\n\nMe diga qual deles você quer remarcar e para quando."
      : "\n\nSe já souber, me diga o novo dia e período de preferência.";
  return `Sem problema! Vou encaminhar para um atendente do ${salonName}, que remarca para você e te responde por aqui. 💬${appointmentLines(upcoming)}${ask}`;
}

// ─── Nota fiscal ─────────────────────────────────────────────────────────────

export function invoiceReply(invoices: AiInvoiceInfo[], timezone: string): string {
  if (invoices.length === 0) {
    return `Não encontrei nota fiscal emitida para o seu número. 🧾\n\nSe você pagou recentemente, ela pode ainda estar sendo emitida. ${NO_ATTENDANT_HINT}`;
  }
  const lines = invoices.map((invoice) => {
    const head = [
      invoice.number ? `NF ${invoice.number}` : "Nota fiscal",
      invoice.issuedAt ? dateInZone(invoice.issuedAt, timezone) : null,
      formatAiPrice(invoice.value),
    ]
      .filter(Boolean)
      .join(" · ");
    return `🧾 ${head}\n${invoice.pdfUrl}`;
  });
  return `Aqui ${invoices.length > 1 ? "estão as suas últimas notas fiscais" : "está a sua nota fiscal"}:\n\n${lines.join("\n\n")}`;
}

// ─── Pix ─────────────────────────────────────────────────────────────────────

export function pixReply(info: AiPixInfo, timezone: string): string {
  const parts: string[] = [];

  if (info.pendingDeposits.length > 0) {
    const lines = info.pendingDeposits.map(
      (deposit) =>
        `💰 ${formatAiPrice(deposit.amount)} — ${ptDate(deposit.appointmentDate)} às ${ptTime(deposit.appointmentTime)}${
          deposit.serviceName ? ` (${deposit.serviceName})` : ""
        }\n   Pague até ${dateTimeInZone(deposit.expiresAt, timezone)}`
    );
    parts.push(
      `Você tem ${info.pendingDeposits.length > 1 ? "sinais pendentes" : "um sinal pendente"}:\n\n${lines.join("\n")}`
    );
  }

  if (info.pixKey) {
    parts.push(`Chave Pix:\n🔑 ${info.pixKey}`);
    if (info.instructions) parts.push(info.instructions);
    parts.push(
      info.pendingDeposits.length > 0
        ? 'Depois de pagar, responda "atendente" para confirmarmos o seu pagamento.'
        : NO_ATTENDANT_HINT
    );
  } else if (info.pendingDeposits.length > 0) {
    parts.push(
      'Ainda não tenho a chave Pix cadastrada aqui. Responda "atendente" que te passamos os dados de pagamento.'
    );
  } else {
    parts.push(
      `Não tenho uma chave Pix cadastrada aqui, e você não tem pagamento pendente. ${NO_ATTENDANT_HINT}`
    );
  }

  return parts.join("\n\n");
}

// ─── Promoções ───────────────────────────────────────────────────────────────

function discountLabel(promotion: AiPromotionInfo): string {
  switch (promotion.type) {
    case "PERCENT":
      return `${promotion.value}% de desconto`;
    case "FIXED":
      return `${formatAiPrice(promotion.value)} de desconto`;
    case "FREE_SERVICE":
      return "serviço grátis";
    default:
      return "condição especial";
  }
}

function promotionConditions(promotion: AiPromotionInfo, timezone: string): string[] {
  const out: string[] = [];
  if (!promotion.allServices && promotion.serviceNames.length > 0) {
    out.push(`em ${promotion.serviceNames.slice(0, 4).join(", ")}`);
  }
  if (promotion.weekdays.length > 0 && promotion.weekdays.length < 7) {
    out.push(`às ${promotion.weekdays.map((day) => WEEKDAY_SHORT[day]).join(", ")}`);
  }
  if (promotion.startMinutes !== null && promotion.endMinutes !== null) {
    out.push(
      `das ${minutesToTime(promotion.startMinutes)} às ${minutesToTime(promotion.endMinutes)}`
    );
  }
  if (promotion.firstAppointmentOnly) out.push("só no primeiro agendamento");
  if (promotion.minPurchase) out.push(`a partir de ${formatAiPrice(promotion.minPurchase)}`);
  out.push(`até ${dateInZone(promotion.endAt, timezone)}`);
  return out;
}

function comboLine(combo: AiComboInfo): string {
  return `🎁 ${combo.name}${combo.price !== null ? `: ${formatAiPrice(combo.price)}` : " (com desconto)"}`;
}

export function promotionsReply(offers: AiOffersInfo, timezone: string): string {
  if (offers.promotions.length === 0 && offers.combos.length === 0) {
    return `No momento não temos promoções ativas. 😉 Vale acompanhar por aqui — quando surgir alguma, é só perguntar de novo!`;
  }

  const blocks: string[] = [];
  for (const promotion of offers.promotions) {
    const title = `🏷️ ${promotion.name} — ${discountLabel(promotion)}`;
    const details = promotionConditions(promotion, timezone).join(" · ");
    const code = promotion.code ? `\n   Cupom: ${promotion.code}` : "";
    blocks.push(`${title}\n   ${details}${code}`);
  }
  if (offers.combos.length > 0) {
    blocks.push(offers.combos.map(comboLine).join("\n"));
  }
  return `Olha o que temos de promoção:\n\n${blocks.join("\n\n")}\n\nQuer aproveitar? É só pedir pra agendar! 📅`;
}

// ─── Fila ────────────────────────────────────────────────────────────────────

const QUEUE_AREA_LABELS: Record<string, string> = {
  HAIR: "Cabelo",
  NAILS: "Manicure e pedicure",
  LASH: "Cílios e sobrancelha",
  OTHER: "Outros",
};

export function queueReply(info: AiQueueInfo, timezone: string): string {
  if (!info.enabled) {
    return `Aqui o atendimento é só com horário marcado, então não temos fila. Quer agendar? 📅`;
  }

  const mine = info.mine;
  if (!mine) {
    const now =
      info.waitingCount === 0
        ? "Hoje a fila está vazia."
        : `Hoje há ${info.waitingCount} ${info.waitingCount === 1 ? "pessoa aguardando" : "pessoas aguardando"}.`;
    const byArea = (info.waitingByArea ?? [])
      .map((row) => `\n• ${QUEUE_AREA_LABELS[row.area] ?? row.area}: ${row.count}`)
      .join("");
    return `Você não está na fila agora. ${now}${byArea}\n\nPara entrar, envie *entrar na fila*. 🙌`;
  }

  if (mine.status === "IN_CHAIR") {
    return `Você já está sendo atendido(a)! ✂️`;
  }

  const ahead = (mine.position ?? 1) - 1;
  const place =
    ahead === 0
      ? "Você é o(a) próximo(a) da fila! 🎉"
      : `Você é o ${mine.position}º da fila — ${ahead} ${ahead === 1 ? "pessoa" : "pessoas"} na sua frente.`;
  const eta = mine.estimatedStartAt
    ? `\n⏱️ Previsão de atendimento: ${dateTimeInZone(mine.estimatedStartAt, timezone)}.`
    : "";
  const service = mine.serviceName ? `\n✂️ ${mine.serviceName}` : "";
  return `${place}${service}${eta}\n\nA posição muda conforme a fila anda — avisamos quando estiver perto da sua vez.`;
}

// ─── Fidelidade ──────────────────────────────────────────────────────────────

export function loyaltyReply(info: AiLoyaltyInfo): string {
  if (!info.programActive) {
    return `No momento não temos programa de fidelidade ativo. 💜`;
  }
  if (!info.clientFound) {
    return `Ainda não encontrei seu cadastro no programa de fidelidade. Assim que você fizer o primeiro atendimento, ele começa a contar! 💜`;
  }

  const lines = [`⭐ Visitas: ${info.totalVisits}`];
  if (info.rewardsAvailable > 0) {
    lines.push(
      `🎁 Você tem ${info.rewardsAvailable} ${info.rewardsAvailable === 1 ? "recompensa disponível" : "recompensas disponíveis"}: ${info.rewardDescription}`
    );
    lines.push('Para resgatar, responda "atendente".');
  } else {
    lines.push(
      `🎁 Faltam ${info.visitsToNextReward} ${info.visitsToNextReward === 1 ? "visita" : "visitas"} para ganhar: ${info.rewardDescription}`
    );
  }
  if (info.cashbackEnabled) lines.push(`💵 Cashback: ${formatAiPrice(info.cashbackBalance)}`);
  return `Seu programa de fidelidade:\n\n${lines.join("\n")}`;
}

// ─── Produtos ────────────────────────────────────────────────────────────────

const STOP_TOKENS = new Set([
  "para",
  "com",
  "dos",
  "das",
  "uma",
  "voces",
  "tem",
  "tenho",
  "quero",
  "preco",
  "valor",
]);

function significantTokens(text: string): string[] {
  return normalizeAiText(text)
    .split(" ")
    .filter((token) => token.length >= 4 && !STOP_TOKENS.has(token));
}

/** Produtos citados na mensagem (nome inteiro, ou palavra do nome em comum). */
export function matchAiProducts(
  message: string | null | undefined,
  products: AiProductInfo[]
): AiProductInfo[] {
  const normalized = normalizeAiText(message);
  if (!normalized) return [];

  const exact = products.filter((product) => {
    const name = normalizeAiText(product.name);
    return name.length > 0 && normalized.includes(name);
  });
  if (exact.length > 0) return exact;

  const wanted = new Set(significantTokens(normalized));
  return products.filter((product) =>
    significantTokens(product.name).some((token) => wanted.has(token))
  );
}

function stockLabel(product: AiProductInfo): string {
  if (product.available === null) return "disponível";
  if (product.available <= 0) return "sem estoque no momento";
  return `${Number.isInteger(product.available) ? product.available : product.available.toFixed(1)} ${product.unitLabel} disponível`;
}

function productLine(product: AiProductInfo): string {
  return `🛍️ ${product.name}: ${formatAiPrice(product.price)} — ${stockLabel(product)}`;
}

export function productsReply(
  products: AiProductInfo[],
  message: string | null | undefined
): string {
  if (products.length === 0) {
    return `No momento não temos produtos cadastrados para venda por aqui. ${NO_ATTENDANT_HINT}`;
  }

  const matched = matchAiProducts(message, products);
  const reserveHint = '\n\nQuer reservar? Responda "atendente" que a gente separa para você. 🛍️';

  if (matched.length > 0) {
    const shown = matched.slice(0, MAX_PRODUCTS_IN_REPLY);
    return `Encontrei:\n\n${shown.map(productLine).join("\n")}${reserveHint}`;
  }

  const inStock = products.filter((product) => product.available === null || product.available > 0);
  if (inStock.length === 0) {
    return `Estamos sem produtos em estoque no momento. ${NO_ATTENDANT_HINT}`;
  }
  const shown = inStock.slice(0, MAX_PRODUCTS_IN_REPLY);
  const extra =
    inStock.length > shown.length
      ? `\n\n(e mais ${inStock.length - shown.length} — pergunte por um!)`
      : "";
  return `Esses são os produtos que temos:\n\n${shown.map(productLine).join("\n")}${extra}${reserveHint}`;
}
