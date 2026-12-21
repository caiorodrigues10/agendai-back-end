import { normalizeText } from "./dateParser";

/**
 * Escolha em lista numerada: aceita o número ("2", "opção 2") ou o nome
 * ("corte", "corte e barba", "quero sobrancelha").
 */
export type ListChoice<T> =
  | { status: "ok"; item: T; index: number }
  | { status: "ambiguous"; indexes: number[] }
  | { status: "none" };

const NUMBER = /^(?:(?:opcao|item|numero)\s*)?(\d{1,2})\.?$/;
const FILLER = /^(?:(?:eu|quero|queria|gostaria de|pode ser|fazer|um|uma|o|a)\s+)+/;

function canon(text: string): string {
  return normalizeText(text)
    .replace(/[+&]/g, " e ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Uma letra a mais, a menos ou trocada ("sombrancelha" → "sobrancelha"). */
function isOneTypoAway(a: string, b: string): boolean {
  if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < Math.min(a.length, b.length) - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) end++;
  return Math.max(a.length, b.length) - start - end <= 1;
}

export function resolveListChoice<T>(
  text: string,
  items: T[],
  labelOf: (item: T) => string
): ListChoice<T> {
  const number = normalizeText(text).match(NUMBER);
  if (number) {
    const index = Number(number[1]);
    const item = items[index - 1];
    return item ? { status: "ok", item, index } : { status: "none" };
  }

  const query = canon(text).replace(FILLER, "");
  if (query.length < 3) return { status: "none" };
  const labels = items.map((item) => canon(labelOf(item)));
  const words = query.split(" ");

  // Do critério mais estrito ao mais tolerante; o primeiro que achar decide.
  const rules: Array<(label: string) => boolean> = [
    (label) => label === query,
    (label) => {
      const labelWords = label.split(" ");
      return words.every((word) =>
        word.length < 3
          ? labelWords.includes(word)
          : labelWords.some((other) => other.startsWith(word))
      );
    },
    (label) => isOneTypoAway(query, label),
  ];
  for (const rule of rules) {
    const found = labels.flatMap((label, i) => (rule(label) ? [i] : []));
    if (found.length === 1) return { status: "ok", item: items[found[0]], index: found[0] + 1 };
    if (found.length > 1) return { status: "ambiguous", indexes: found.map((i) => i + 1) };
  }
  return { status: "none" };
}
