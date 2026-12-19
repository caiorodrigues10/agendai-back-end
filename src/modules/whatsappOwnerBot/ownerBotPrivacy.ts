import { toSafeOwnerBotError } from "./ownerBotErrors";

/**
 * Privacidade do assistente do dono.
 *
 * O bot pode receber CPF, CNPJ, telefone ou e-mail em uma frase livre. A
 * sanitização acontece na fronteira: antes de responder, persistir o estado,
 * auditar ou registrar um log. O mesmo texto não pode escapar por caminhos
 * diferentes.
 */

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu;
// Documentos aceitam ponto, barra, hífen ou espaço como separadores.
const CNPJ_FORMATTED_PATTERN = /(?<!\d)\d{2}(?:[\s.-]*\d{3}){2}[\s./-]*\d{4}[\s.-]*\d{2}(?!\d)/gu;
const CNPJ_PATTERN = /(?<!\d)\d{14}(?!\d)/gu;
const CPF_FORMATTED_PATTERN = /(?<!\d)\d{3}[\s.-]*\d{3}[\s.-]*\d{3}[\s.-]*\d{2}(?!\d)/gu;
const CPF_PATTERN = /(?<!\d)\d{11}(?!\d)/gu;
const PHONE_FORMATTED_PATTERN =
  /(?<![\w*])\+?55[\s.-]*\(?\d{2}\)?[\s.-]*\d{4,5}[\s.-]*\d{4}(?![\w*])/gu;
// Inclui o prefixo 0 de operadora e números de 8 a 9 dígitos locais.
const PHONE_LOCAL_PATTERN = /(?<![\w*])\(?0?\d{2}\)?[\s.-]*\d{4,5}[\s.-]*\d{4}(?![\w*])/gu;
const PHONE_COMPACT_PATTERN = /(?<!\d)(?:\+?55)?\d{10,11}(?!\d)/gu;

function replaceAll(value: string, pattern: RegExp, replacement: string): string {
  return value.replace(pattern, replacement);
}

/** Remove telefones de um valor que já está no contexto de telefone. */
export function sanitizeOwnerBotPhone(value: string): string {
  return replaceAll(
    replaceAll(
      replaceAll(value, PHONE_FORMATTED_PATTERN, "[REDACTED_PHONE]"),
      PHONE_LOCAL_PATTERN,
      "[REDACTED_PHONE]"
    ),
    PHONE_COMPACT_PATTERN,
    "[REDACTED_PHONE]"
  );
}

/** Remove documentos de um valor que já está no contexto de CPF/CNPJ. */
export function sanitizeOwnerBotDocument(value: string): string {
  const withoutEmail = replaceAll(value, EMAIL_PATTERN, "[REDACTED_EMAIL]");
  const withoutFormattedCnpj = replaceAll(withoutEmail, CNPJ_FORMATTED_PATTERN, "[REDACTED_CNPJ]");
  const withoutCnpj = replaceAll(withoutFormattedCnpj, CNPJ_PATTERN, "[REDACTED_CNPJ]");
  const withoutFormattedCpf = replaceAll(withoutCnpj, CPF_FORMATTED_PATTERN, "[REDACTED_CPF]");
  return replaceAll(withoutFormattedCpf, CPF_PATTERN, "[REDACTED_CPF]");
}

/** Remove documentos e contatos de um texto livre. */
export function sanitizeOwnerBotText(value: string): string {
  return sanitizeOwnerBotDocument(value)
    .replace(CPF_PATTERN, "[REDACTED_CPF]")
    .replace(PHONE_FORMATTED_PATTERN, "[REDACTED_PHONE]")
    .replace(PHONE_LOCAL_PATTERN, "[REDACTED_PHONE]")
    .replace(PHONE_COMPACT_PATTERN, "[REDACTED_PHONE]");
}

function keyKind(key: string): "email" | "phone" | "document" | "generic" {
  const normalized = key.toLowerCase();
  if (normalized.includes("email") || normalized.includes("e_mail")) return "email";
  if (
    normalized.includes("phone") ||
    normalized.includes("telefone") ||
    normalized.includes("celular") ||
    normalized.includes("whatsapp")
  ) {
    return "phone";
  }
  if (
    normalized.includes("cpf") ||
    normalized.includes("cnpj") ||
    normalized.includes("document")
  ) {
    return "document";
  }
  return "generic";
}

/** Sanitiza strings em qualquer estrutura serializável. */
export function sanitizeOwnerBotValue(
  value: unknown,
  seen = new WeakSet<object>(),
  key = ""
): unknown {
  if (typeof value === "string") {
    switch (keyKind(key)) {
      case "email":
        return replaceAll(value, EMAIL_PATTERN, "[REDACTED_EMAIL]");
      case "phone":
        return sanitizeOwnerBotPhone(value);
      case "document":
        return sanitizeOwnerBotDocument(value);
      default:
        return sanitizeOwnerBotText(value);
    }
  }
  if (!value || typeof value !== "object") return value;
  if (value instanceof Date) return value;
  if (seen.has(value)) return "[REDACTED_CYCLE]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeOwnerBotValue(item, seen, key));
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([childKey, child]) => [
      childKey,
      sanitizeOwnerBotValue(child, seen, childKey),
    ])
  );
}

/** Versão tipada para as entidades do comando. */
export function sanitizeOwnerBotEntities<T extends Record<string, unknown>>(entities: T): T {
  return sanitizeOwnerBotValue(entities) as T;
}

/** Objeto compacto e seguro para logger. */
export function ownerBotSafeLogError(error: unknown): {
  name: string;
  message: string;
} {
  const safe = toSafeOwnerBotError(error);
  return {
    name: error instanceof Error ? error.name : "UnknownError",
    message: sanitizeOwnerBotText(safe.message).slice(0, 300),
  };
}
