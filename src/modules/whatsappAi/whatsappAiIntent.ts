/**
 * Detecção de intenção do atendente de IA.
 *
 * Heurística por palavra-chave — determinística e barata. O texto é
 * normalizado (minúsculas, sem acento) e as palavras curtas são comparadas
 * por token exato: sem isso, "boa noite" casaria com "oi" (dentro de
 * "noite") e "horário" casaria com agendamento e com horário de funcionamento
 * ao mesmo tempo.
 */

export type AiIntent =
  | "scheduling"
  | "reschedule"
  | "cancel"
  | "pricing"
  | "hours"
  | "location"
  | "human_transfer"
  | "invoice"
  | "pix"
  | "promotions"
  | "queue"
  | "loyalty"
  | "products"
  | "greeting"
  | "farewell"
  | "unknown";

export type AiIntentResult = {
  intent: AiIntent;
  confidence: number;
  entities: Record<string, unknown>;
};

export const AI_INTENTS: AiIntent[] = [
  "scheduling",
  "reschedule",
  "cancel",
  "pricing",
  "hours",
  "location",
  "human_transfer",
  "invoice",
  "pix",
  "promotions",
  "queue",
  "loyalty",
  "products",
  "greeting",
  "farewell",
  "unknown",
];

/**
 * Intenções que a IA nunca resolve sozinha: a conversa vai para um atendente.
 * Cancelar e remarcar mexem na agenda (política de aviso, sinal, vaga), então
 * quem decide é uma pessoa.
 */
export const HUMAN_HANDOFF_INTENTS: ReadonlySet<AiIntent> = new Set<AiIntent>([
  "human_transfer",
  "cancel",
  "reschedule",
]);

const INTENT_KEYWORDS: Record<Exclude<AiIntent, "unknown">, string[]> = {
  scheduling: [
    "agendar",
    "agendamento",
    "agendamentos",
    "marcar",
    "reservar",
    "reserva",
    "disponibilidade",
    "disponivel",
    "vaga",
    "horario livre",
    "tem horario",
    "tem vaga",
    "um horario",
  ],
  reschedule: [
    "remarcar",
    "remarcacao",
    "reagendar",
    "reagendamento",
    "mudar horario",
    "trocar horario",
    "mudar o horario",
    "trocar o horario",
    "mudar o dia",
    "trocar o dia",
    "adiar",
  ],
  cancel: [
    "cancelar",
    "cancelamento",
    "cancela",
    "desmarcar",
    "desmarco",
    "nao vou poder ir",
    "nao posso ir",
    "nao consigo ir",
    "nao vou conseguir ir",
  ],
  pricing: [
    "preco",
    "precos",
    "valor",
    "valores",
    "quanto custa",
    "quanto e",
    "quanto faz",
    "quanto sai",
    "tabela de precos",
    "quanto pagaria",
    "custa quanto",
    "qual o valor",
    "qual valor",
  ],
  hours: [
    "horario",
    "horarios",
    "funcionamento",
    "funciona",
    "que horas",
    "abre",
    "fecha",
    "aberto",
    "fechado",
    "abre as",
    "fecha as",
    "que horas abre",
    "que horas fecha",
  ],
  location: [
    "endereco",
    "localizacao",
    "onde fica",
    "onde voces ficam",
    "onde e",
    "como chegar",
    "mapa",
    "rua",
    "avenida",
    "cep",
  ],
  human_transfer: [
    "atendente",
    "pessoa",
    "humano",
    "humana",
    "falar com",
    "suporte",
    "alguem",
    "responsavel",
  ],
  invoice: [
    "nota fiscal",
    "notas fiscais",
    "nfe",
    "nfse",
    "nfs e",
    "nf",
    "minha nota",
    "quero a nota",
    "quero minha nota",
    "emitir nota",
    "enviar nota",
    "mandar nota",
    "segunda via",
    "recibo",
  ],
  pix: [
    "pix",
    "chave pix",
    "qr code",
    "copia e cola",
    "sinal",
    "deposito",
    "pagamento",
    "pagar",
    "como pago",
  ],
  promotions: [
    "promocao",
    "promocoes",
    "desconto",
    "descontos",
    "cupom",
    "cupons",
    "oferta",
    "ofertas",
    "combo",
    "combos",
    "em promocao",
  ],
  queue: [
    "fila",
    "minha vez",
    "minha posicao",
    "posicao",
    "na frente",
    "tempo de espera",
    "quanto tempo de espera",
    "espera",
    "falta muito",
    "ja vai chegar minha vez",
  ],
  loyalty: [
    "fidelidade",
    "programa de fidelidade",
    "cartao fidelidade",
    "pontos",
    "meus pontos",
    "cashback",
    "recompensa",
    "brinde",
    "quantas visitas",
    "resgatar",
  ],
  products: [
    "produto",
    "produtos",
    "estoque",
    "voces vendem",
    "vende",
    "vendem",
    "a venda",
    "shampoo",
    "condicionador",
    "pomada",
    "hidratante",
    "racao",
  ],
  greeting: [
    "oi",
    "ola",
    "bom dia",
    "boa tarde",
    "boa noite",
    "hello",
    "hi",
    "e ai",
    "eai",
    "fala",
    "tudo bem",
    "beleza",
  ],
  farewell: [
    "tchau",
    "ate mais",
    "ate logo",
    "obrigado",
    "obrigada",
    "valeu",
    "falou",
    "bye",
    "goodbye",
  ],
};

/** Remove acento, baixa a caixa e normaliza espaços — "códigos" viram "codigos". */
export function normalizeAiText(text: string | null | undefined): string {
  return (text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Casa a palavra-chave no texto.
 * Sempre por palavra inteira, para frases e palavras soltas: evita "boa noite"
 * casar com "oi" e "pacote ainda" casar com "e ai".
 */
function matchesKeyword(normalized: string, tokens: Set<string>, keyword: string): boolean {
  const normalizedKeyword = normalizeAiText(keyword);
  if (!normalizedKeyword) return false;
  if (normalizedKeyword.includes(" ")) return ` ${normalized} `.includes(` ${normalizedKeyword} `);
  return tokens.has(normalizedKeyword);
}

/** Prioridade em empate: pedidos explícitos vencem o agendamento. */
const INTENT_TIE_PRIORITY: AiIntent[] = [
  "human_transfer",
  "cancel",
  "reschedule",
  "invoice",
  "pix",
  "queue",
  "loyalty",
  "promotions",
  "products",
  "pricing",
  "location",
  "hours",
  "scheduling",
  "greeting",
  "farewell",
];

function tieRank(intent: AiIntent): number {
  const index = INTENT_TIE_PRIORITY.indexOf(intent);
  return index === -1 ? INTENT_TIE_PRIORITY.length : index;
}

/** Detecta a intenção dominante do texto. */
export function detectAiIntent(content: string | null | undefined): AiIntentResult {
  const normalized = normalizeAiText(content);
  const tokens = new Set(normalized.split(" ").filter(Boolean));

  // Negação explícita ("não quero agendar") derruba scheduling/reschedule:
  // "não quero agendar, quanto custa?" é pergunta de preço, não agendamento.
  const negatedBooking = /(^|\s)(nao|nunca)\s+(quero|preciso|queria|quero mais|pretendo)\b/.test(
    normalized
  );

  let bestIntent: AiIntent = "unknown";
  let bestConfidence = 0;
  let bestKeywords: string[] = [];

  const matches = new Map<AiIntent, string[]>();
  for (const [intent, keywords] of Object.entries(INTENT_KEYWORDS)) {
    if (
      negatedBooking &&
      (intent === "scheduling" || intent === "reschedule" || intent === "cancel")
    )
      continue;
    const matched = keywords.filter((keyword) => matchesKeyword(normalized, tokens, keyword));
    if (matched.length > 0) matches.set(intent as AiIntent, matched);
  }

  // Em "quero marcar um horário", a palavra "horário" é o que se quer marcar,
  // não uma pergunta sobre o funcionamento.
  const onlySaysHorario = matches.get("hours")?.every((k) => k === "horario" || k === "horarios");
  const asksOpening = /\bhorarios? de (funcionamento|atendimento)\b/.test(normalized);
  if (matches.has("scheduling") && onlySaysHorario && !asksOpening) matches.delete("hours");

  for (const [intent, matched] of matches) {

    const confidence = Math.min(0.5 + matched.length * 0.15, 0.95);
    if (
      confidence > bestConfidence ||
      (confidence === bestConfidence && tieRank(intent) < tieRank(bestIntent))
    ) {
      bestConfidence = confidence;
      bestIntent = intent;
      bestKeywords = matched;
    }
  }

  if (bestIntent === "unknown") {
    return { intent: "unknown", confidence: 0.3, entities: {} };
  }

  return {
    intent: bestIntent,
    confidence: bestConfidence,
    entities: { matchedKeywords: bestKeywords },
  };
}

/** A mensagem pede para falar com uma pessoa? */
export function isHumanTransferRequest(content: string | null | undefined): boolean {
  return detectAiIntent(content).intent === "human_transfer";
}

const ACK_PATTERN = /^(ok|okay|okk|ta|ta bom|certo|entendi|show|combinado|perfeito)$/;

/** "ok", "👍": o cliente só acusou o recebimento; não há o que responder. */
export function isAiAcknowledgement(content: string): boolean {
  const normalized = normalizeAiText(content);
  if (normalized) return ACK_PATTERN.test(normalized);
  return /\p{Extended_Pictographic}/u.test(content);
}

/**
 * Só pedidos que exigem uma pessoa transferem a conversa. Mensagem não
 * entendida recebe o menu (que ensina a pedir "atendente"): transferir por
 * dúvida deixava o bot mudo com o cliente.
 */
export function shouldEscalate(result: AiIntentResult): boolean {
  return HUMAN_HANDOFF_INTENTS.has(result.intent);
}
