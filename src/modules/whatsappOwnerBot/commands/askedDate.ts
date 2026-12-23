import { normalizeText, parseOwnerBotFutureDate } from "../dateParser";

const MONTH =
  "janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro";
const DAY = [
  "depois de amanha",
  "amanha",
  "hoje",
  "(?:domingo|segunda|terca|quarta|quinta|sexta|sabado)(?:[- ]feira)?",
  "\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?",
  `(?:dia )?\\d{1,2} de (?:${MONTH})`,
  "dia \\d{1,2}",
].join("|");

const FIND_DAY = new RegExp(`\\b(?:${DAY})\\b`);

/** Palavras que podem cercar o dia sem mudar o pedido. */
const FILLERS = new Set(
  (
    "e ai entao mas agora tambem para pra pro no na nesse nessa neste nesta nos nas o a os as em de do da esse essa este esta " +
    "proximo proxima que vem como ta estao fica ficou vai ser sera tem tenho temos eu nos alguem algum alguma " +
    "algo coisa cliente clientes agendamento agendamentos marcado marcada marcados quem qual quais " +
    "quantos quantas agenda ver veja mostra mostrar manda me quero queria saber olha consultar so favor por"
  ).split(" ")
);

const NUMBER_WORDS = [
  "primeiro", "dois", "tres", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez",
  "onze", "doze", "treze", "quatorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove", "vinte",
  "vinte e um", "vinte e dois", "vinte e tres", "vinte e quatro", "vinte e cinco", "vinte e seis",
  "vinte e sete", "vinte e oito", "vinte e nove", "trinta", "trinta e um",
];

function clean(raw: string): string {
  let text = normalizeText(raw)
    .replace(/[?!.,;]+/g, " ")
    .replace(/(\d)\s*(?:º|°|o\b)/g, "$1")
    .replace(/\b(?:hj)\b/g, "hoje")
    .replace(/\b(?:amanh|amnh|amn)\b/g, "amanha")
    .replace(/\b(?:p|pa)\b/g, "para")
    .replace(/\btbm?\b/g, "tambem")
    .replace(/\s+/g, " ")
    .trim();
  // "dia vinte e quatro" → "dia 24" (do maior para o menor, por causa de "vinte e um")
  for (let index = NUMBER_WORDS.length - 1; index >= 0; index--) {
    text = text.replace(new RegExp(`\\bdia ${NUMBER_WORDS[index]}\\b`), `dia ${index + 1}`);
  }
  return text.replace(/\bdia um\b/, "dia 1");
}

/** "e 24", "e o 24": número solto depois de "e"/artigo é um dia do mês. */
function withBareDay(text: string): string {
  if (FIND_DAY.test(text)) return text;
  return text.replace(
    /\b(e|o|no|pro|pra|para) (3[01]|[12]\d|0?[1-9])(?![\d/:h])\b(?! (?:h|hora|horas|reais|clientes?)\b)/,
    "$1 dia $2"
  );
}

/** "e …", "mas e …": emenda na consulta anterior, sem citar agenda ou clientes. */
export function isContinuationQuestion(raw: string): boolean {
  const text = clean(raw);
  return (
    /^(?:e|mas|entao)\b/.test(text) &&
    !/\b(?:agenda|agendamentos?|clientes?|marcad[oa]s?|quem)\b/.test(text)
  );
}

/** A frase é só uma pergunta sobre um dia? ("e 24?", "e o dia 24 como tá?") */
export function isDayQuestion(raw: string): boolean {
  const text = withBareDay(clean(raw));
  const day = text.match(FIND_DAY)?.[0];
  if (!day) return false;
  return text
    .replace(day, " ")
    .split(" ")
    .every((word) => !word || FILLERS.has(word));
}

/** Dia citado na frase, em "YYYY-MM-DD"; `null` se não houver. */
export function askedDate(raw: string, today: string): string | null {
  const found = withBareDay(clean(raw)).match(FIND_DAY)?.[0];
  // "sexta-feira" → "sexta"
  return found ? parseOwnerBotFutureDate(found.replace(/[- ]feira$/, ""), today) : null;
}
