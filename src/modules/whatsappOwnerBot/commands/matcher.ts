import type { BusinessSegment } from "@prisma/client";
import { normalizeText } from "../dateParser";
import { ownerBotRuntimeEnabled } from "./runtime";
import type { OwnerBotCommand, OwnerBotRiskClass } from "./types";

/**
 * Casa a mensagem do dono com um comando do registry.
 *
 * Duas passadas:
 * 1. gatilhos exatos (regex) — pontuação pelo tamanho do trecho casado;
 * 2. fallback aproximado (distância de edição por token) — para erros de
 *    digitação e abreviações ("faturmento", "caixa hj").
 *
 * Abaixo do limiar, o matcher devolve as alternativas para o serviço
 * desambiguar com o dono (nunca executa no escuro).
 */

export type OwnerBotCommandMatch = {
  command: OwnerBotCommand;
  score: number;
};

export type OwnerBotMatchResult = {
  best?: OwnerBotCommandMatch;
  alternatives: OwnerBotCommandMatch[];
};

const EXACT_THRESHOLD = 6;
const FUZZY_THRESHOLD = 0.66;

export function matchOwnerBotCommand(
  rawText: string,
  commands: OwnerBotCommand[],
  segment?: BusinessSegment | null
): OwnerBotMatchResult {
  const text = normalizeText(rawText).replace(/\s+/g, " ");
  if (!text) return { alternatives: [] };

  const applicable = commands.filter(
    (command) => ownerBotRuntimeEnabled(command) && commandApplies(command, segment)
  );
  const exact: OwnerBotCommandMatch[] = [];

  for (const command of applicable) {
    let best = 0;
    for (const trigger of command.triggers) {
      const match = text.match(trigger);
      if (!match) continue;
      const matched = match[0].trim();
      // Gatilho mais específico (mais palavras) pontua mais.
      const words = matched.split(/\s+/).filter(Boolean).length;
      const score = matched.length + words * 3 + riskBonus(command.risk);
      if (score > best) best = score;
    }
    if (best > 0) exact.push({ command, score: best });
  }

  if (exact.length) {
    exact.sort(compareMatches);
    const best = exact[0];
    if (best.score >= EXACT_THRESHOLD) {
      // Empate exato: dois comandos casam igual → ambiguidade (nunca o
      // primeiro "por acaso"). O dono escolhe por número.
      const tied = exact.filter((item) => item.score === best.score);
      if (tied.length > 1) {
        return { alternatives: tied.slice(0, 4) };
      }
      return { best, alternatives: exact.slice(1, 4) };
    }
    // empate perto: devolve alternativas para o dono escolher
    const close = exact.filter((item) => best.score - item.score <= 2);
    if (close.length > 1) {
      return { alternatives: close.slice(0, 4) };
    }
  }

  const fuzzy = fuzzyMatches(text, applicable);
  if (fuzzy.length && fuzzy[0].score >= FUZZY_THRESHOLD) {
    const best = fuzzy[0];
    const tied = fuzzy.filter((item) => Math.abs(item.score - best.score) < 1e-9);
    if (tied.length > 1) {
      return { alternatives: tied.slice(0, 4) };
    }
    return { best, alternatives: fuzzy.slice(1, 4) };
  }

  return { alternatives: fuzzy.slice(0, 4) };
}

/** Ordena por score e, em empate, pelo id canônico do comando. */
function compareMatches(a: OwnerBotCommandMatch, b: OwnerBotCommandMatch): number {
  const scoreDifference = b.score - a.score;
  if (Math.abs(scoreDifference) > 1e-9) return scoreDifference;
  return a.command.id.localeCompare(b.command.id, "en");
}

/**
 * Ação pede prioridade sobre consulta quando os dois casam.
 * Ex.: "gastei 80 de produto" deve virar despesa, não consulta de estoque.
 */
function riskBonus(risk: OwnerBotRiskClass): number {
  if (risk === "SENSITIVE") return 8;
  if (risk === "WRITE") return 5;
  return 0;
}

/** O comando está disponível no segmento? */
export function commandApplies(
  command: OwnerBotCommand,
  segment?: BusinessSegment | null
): boolean {
  if (!command.segments || !segment) return true;
  return command.segments.includes(segment);
}

function fuzzyMatches(text: string, commands: OwnerBotCommand[]): OwnerBotCommandMatch[] {
  const tokens = text.split(" ").filter((token) => token.length > 1);
  if (!tokens.length) return [];

  const results: OwnerBotCommandMatch[] = [];
  for (const command of commands) {
    const keywords = commandKeywords(command);
    if (!keywords.length) continue;

    let matched = 0;
    let strong = 0;
    let similarityTotal = 0;
    for (const token of tokens) {
      // O fallback deve usar o MELHOR keyword de cada token. `Math.min`
      // escolhia a pior coincidência e tornava o matcher fuzzy inoperante.
      const best = keywords.reduce(
        (acc, keyword) => Math.max(acc, similarity(token, keyword)),
        0
      );
      if (best >= FUZZY_THRESHOLD) {
        matched += 1;
        similarityTotal += best;
        if (token.length >= 4) strong += 1;
      }
    }
    const coverage = matched / tokens.length;
    if (!strong) continue;
    const averageSimilarity = similarityTotal / matched;
    // Cobertura mede quantos tokens foram entendidos; similaridade mede o
    // quão próximo cada um está. O score final usa os dois, sem tratar
    // 0,67 e 1,00 como a mesma evidência.
    const score = coverage * 0.4 + averageSimilarity * 0.6;
    results.push({ command, score });
  }

  results.sort(compareMatches);
  return results;
}

/** Palavras-chave do comando: as declaradas ou as extraídas dos gatilhos. */
export function commandKeywords(command: OwnerBotCommand): string[] {
  if (command.keywords?.length) return command.keywords.map((word) => normalizeText(word));
  const words = new Set<string>();
  for (const trigger of command.triggers) {
    const source = trigger.source;
    const literal = source.replace(/[.*+?^${}()|[\]\\]/g, " ").replace(/\\b|\\d|\?|\+|\*/g, " ");
    for (const token of literal.split(/\s+/)) {
      const clean = token.trim();
      if (clean.length >= 4 && /^[a-z0-9]+$/.test(clean)) words.add(clean);
    }
  }
  return [...words];
}

/** Similaridade 0..1 entre dois tokens (distância de edição normalizada). */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const distance = levenshtein(a, b);
  const longest = Math.max(a.length, b.length);
  return 1 - distance / longest;
}

function levenshtein(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const matrix: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < rows; i += 1) matrix[i][0] = i;
  for (let j = 0; j < cols; j += 1) matrix[0][j] = j;

  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost
      );
    }
  }
  return matrix[a.length][b.length];
}
