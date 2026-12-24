import { normalizeText, parseOwnerBotDate, parseOwnerBotTime } from "./dateParser";
import {
  extractOwnerBotAmount,
  extractOwnerBotPaymentMethod,
  extractOwnerBotPhone,
} from "./commands/extractors";
import type { OwnerBotContinuationField, OwnerBotListItem } from "./types";

export const OWNER_BOT_CONTINUATION_MAX_TEXT_LENGTH = 300;

export type OwnerBotContinuationParseResult =
  { ok: true; value: string | number } | { ok: false; message: string };

/**
 * Cancelamento explícito de uma coleta genérica.
 *
 * Em uma lista, `2` escolhe a segunda opção. Em um campo, `2` continua sendo
 * um valor válido (por exemplo, R$ 2). Só a confirmação usa `2` como "não".
 */
export function isOwnerBotContinuationCancellation(
  text: string,
  step: "FIELD" | "SELECT" | "CONFIRM"
): boolean {
  const normalized = normalizeText(text)
    .replace(/[.!?…\s]+$/u, "")
    .trim();
  if (["nao", "cancelar", "cancela", "parar"].includes(normalized)) return true;
  return step === "CONFIRM" && normalized === "2";
}

/** Interpreta a escolha numérica de uma lista. */
export function parseOwnerBotListSelection(
  text: string,
  items: OwnerBotListItem[]
): { ok: true; item: OwnerBotListItem; index: number } | { ok: false } {
  const normalized = normalizeText(text).trim();
  const match = normalized.match(/^(?:(?:opcao|item|numero)\s*)?(\d{1,2})\.?$/);
  if (!match) return { ok: false };
  const index = Number(match[1]);
  const item = items[index - 1];
  return item ? { ok: true, item, index } : { ok: false };
}

/**
 * Converte a resposta do dono em um único valor de continuation.
 *
 * A função não conhece o comando: apenas valida o tipo pedido e devolve o
 * valor canônico. O serviço mescla esse valor às entidades preservadas.
 */
export function parseOwnerBotContinuationValue(
  field: OwnerBotContinuationField,
  text: string,
  options: { today?: string } = {}
): OwnerBotContinuationParseResult {
  const trimmed = text.trim();

  if (field === "amount") {
    const amount = extractOwnerBotAmount(trimmed);
    if (!amount || amount <= 0) {
      return { ok: false, message: "Qual o valor? (ex.: 80 ou R$ 1.200,50)" };
    }
    return { ok: true, value: amount };
  }

  if (field === "paymentMethod") {
    // Na resposta à pergunta, "crédito" e "débito" sozinhos valem.
    const answer = normalizeText(trimmed).replace(/^(credito|debito)\b/, "no $1");
    const method = extractOwnerBotPaymentMethod(answer);
    if (!method) {
      return { ok: false, message: "Responda: Pix, Dinheiro, Crédito ou Débito." };
    }
    return { ok: true, value: method };
  }

  if (field === "openingBalance" || field === "countedCash") {
    // Zero é resposta válida (gaveta vazia), e só um valor sozinho é aceito.
    const answer = normalizeText(trimmed).replace(/[.!\s]+$/, "");
    if (/^(zero|nada|vazio)$/.test(answer)) return { ok: true, value: 0 };
    const match = answer.match(/^(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+|\d+)(?:[.,](\d{1,2}))?(?:\s*reais)?$/);
    if (!match) {
      return { ok: false, message: "Qual o valor em dinheiro? (ex.: 0, 350 ou 1.200,50)" };
    }
    return { ok: true, value: Number(`${match[1].replace(/\./g, "")}.${match[2] ?? 0}`) };
  }

  if (field === "phone") {
    const phone = extractOwnerBotPhone(trimmed);
    if (!phone) {
      return { ok: false, message: "Qual o WhatsApp? (DDD + número)" };
    }
    return { ok: true, value: phone };
  }

  if (field === "date") {
    const date = parseOwnerBotDate(trimmed, options.today);
    if (!date) {
      return { ok: false, message: 'Qual dia? (ex.: 28/10 ou "sexta")' };
    }
    return { ok: true, value: date };
  }

  if (field === "time") {
    const time = parseOwnerBotTime(trimmed);
    if (!time) {
      return { ok: false, message: "Que horas? (ex.: 17:00)" };
    }
    return { ok: true, value: time };
  }

  if (
    field === "subject" ||
    field === "clientName" ||
    field === "serviceName" ||
    field === "staffName"
  ) {
    if (!trimmed) {
      return { ok: false, message: "Responda com o valor, por favor." };
    }
    if (trimmed.length > OWNER_BOT_CONTINUATION_MAX_TEXT_LENGTH) {
      return {
        ok: false,
        message: `Use até ${OWNER_BOT_CONTINUATION_MAX_TEXT_LENGTH} caracteres.`,
      };
    }
    return { ok: true, value: trimmed };
  }

  return { ok: false, message: "Não consegui entender esse dado." };
}
