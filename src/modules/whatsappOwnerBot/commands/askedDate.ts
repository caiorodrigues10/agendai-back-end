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

/** A frase inteira é só "e o dia 24?", "pra sexta?", "e o 24?"… */
const DAY_QUESTION = new RegExp(
  `^(?:e )?(?:ai )?(?:(?:para|pra|pro|no|na|o|a|em) )*(?:(?:${DAY})|(?<=\\b(?:o|no|pro) )\\d{1,2})$`
);

function clean(raw: string): string {
  return normalizeText(raw)
    .replace(/[?!.,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isDayQuestion(raw: string): boolean {
  return DAY_QUESTION.test(clean(raw));
}

/** Dia citado na frase, em "YYYY-MM-DD"; `null` se não houver. */
export function askedDate(raw: string, today: string): string | null {
  const text = clean(raw);
  let found = text.match(FIND_DAY)?.[0];
  // "e o 24?" — número solto só vale quando a frase é a própria pergunta.
  if (!found && DAY_QUESTION.test(text)) found = `dia ${text.match(/\d{1,2}$/)?.[0]}`;
  if (!found) return null;
  // "sexta-feira" → "sexta"
  return parseOwnerBotFutureDate(found.replace(/[- ]feira$/, ""), today);
}
