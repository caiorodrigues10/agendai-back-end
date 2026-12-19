import { normalizeText } from "../dateParser";
import { similarity } from "./matcher";
import type { OwnerBotCommandContext, OwnerBotEntities, OwnerBotPeriod } from "./types";

/**
 * Utilidades compartilhadas pelos comandos do assistente.
 */

/** Limite de caracteres por mensagem (WhatsApp fica ruim em textos longos). */
export const OWNER_BOT_MAX_MESSAGE_LENGTH = 1500;

/** Corta o texto preservando o começo (as mensagens são listas curtas). */
export function truncateMessage(text: string, max = OWNER_BOT_MAX_MESSAGE_LENGTH): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 3).trimEnd()}...`;
}

/** Período do pedido; sem período no texto, usa o padrão do comando. */
export function periodOrDefault(
  entities: OwnerBotEntities,
  ctx: OwnerBotCommandContext,
  fallback: "day" | "week" | "month"
): OwnerBotPeriod {
  if (entities.period) return entities.period;
  return ctx.periods[fallback] ?? ctx.periods.day;
}

/** Linha de sugestão no fim da resposta. */
export function suggestionsLine(suggestions: string[] | undefined): string {
  if (!suggestions?.length) return "";
  return `\n\n${suggestions.map((suggestion) => `• ${suggestion}`).join("\n")}`;
}

/**
 * Resumo padronizado de ação de escrita: `"Ação — sujeito"` + detalhes em
 * lista. É o texto que vira `confirmation.summary` e aparece no resultado —
 * todo comando de escrita (inclusive os das Fases 3 a 5) usa este formato.
 */
export function writeSummary(action: string, subject?: string, details?: string[]): string {
  const head = subject ? `${action} — ${subject}` : action;
  if (!details?.length) return head;
  return [head, ...details.map((detail) => `• ${detail}`)].join("\n");
}

/** Normaliza nome para comparação. */
export function normalizeName(value: string): string {
  return normalizeText(value).replace(/\s+/g, " ").trim();
}

export type OwnerBotNameMatch<T> = {
  /** Melhor item, preservado para compatibilidade com os comandos. */
  item: T;
  score: number;
  /**
   * Itens com a mesma pontuação máxima. Quando há mais de um, o comando
   * deve mostrar a lista numerada em vez de escolher silenciosamente.
   */
  ambiguousItems: T[];
};

/**
 * Encontra o melhor item de uma lista pelo nome citado pelo dono.
 * Aceita correspondência parcial ("maria" para "Maria Silva") e tolerante a
 * erro de digitação ("mraia" para "Maria").
 */
export function findByName<T>(
  items: T[],
  query: string | undefined,
  getName: (item: T) => string
): OwnerBotNameMatch<T> | undefined {
  if (!query) return undefined;
  const target = normalizeName(query);
  if (!target) return undefined;

  const scored: Array<{ item: T; score: number }> = [];
  for (const item of items) {
    const name = normalizeName(getName(item));
    if (!name) continue;
    let score = similarity(target, name);
    if (name.includes(target) || target.includes(name)) score = Math.max(score, 0.9);
    const parts = name.split(" ");
    const first = parts[0];
    if (first && (first.includes(target) || target.includes(first))) {
      score = Math.max(score, 0.85);
    }
    if (score >= 0.6) scored.push({ item, score });
  }

  if (!scored.length) return undefined;
  const bestScore = Math.max(...scored.map((candidate) => candidate.score));
  const best = scored.find((candidate) => candidate.score === bestScore)!;
  const ambiguousItems = scored
    .filter((candidate) => candidate.score === bestScore)
    .map((candidate) => candidate.item);
  return { item: best.item, score: best.score, ambiguousItems };
}

/** Resolve por id selecionado e, como fallback, pelo nome citado. */
export function findByIdOrName<T>(
  items: T[],
  id: string | undefined,
  query: string | undefined,
  getName: (item: T) => string
): OwnerBotNameMatch<T> | undefined {
  if (id) {
    // Um id explícito nunca pode cair no fuzzy por nome: isso poderia operar
    // em outro registro quando a seleção antiga estiver fora da página atual.
    const byId = items.find((item) => (item as { id?: string }).id === id);
    return byId ? { item: byId, score: 1, ambiguousItems: [] } : undefined;
  }
  return findByName(items, query, getName);
}

/** Encontra um item pelo id devolvido por uma lista numerada. */
export function findById<T extends { id: string }>(
  items: T[],
  id: string | undefined
): { item: T; score: number } | undefined {
  if (!id) return undefined;
  const item = items.find((candidate) => candidate.id === id);
  return item ? { item, score: 1 } : undefined;
}

/** Divide uma lista em linhas numeradas (máx. N itens). */
export function numberedList(items: Array<{ label: string }>, max = 10): string {
  return items
    .slice(0, max)
    .map((item, index) => `${index + 1}. ${item.label}`)
    .join("\n");
}

/** Data curta em pt-BR a partir de "YYYY-MM-DD". */
export function shortDate(isoDate: string): string {
  const [, month, day] = isoDate.split("-");
  if (!month || !day) return isoDate;
  return `${day}/${month}`;
}

/** Converte "YYYY-MM-DD" em Date no fuso do salão (meia-noite local). */
export function isoDateToLocalDate(isoDate: string, _timezone: string): Date {
  return new Date(`${isoDate}T00:00:00.000Z`);
}
