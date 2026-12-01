import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Segredo de sessão de upload.
 *
 * O backend gera o token; o banco guarda só o SHA-256. O cliente apresenta o
 * token para (a) continuar a mesma sessão de upload e (b) apagar uma imagem
 * PENDING. Sem o token, um UUID adivinhado não basta.
 */
export function generateUploadToken(): string {
  return randomBytes(32).toString("base64url");
}

/** SHA-256 (hex) do token — é o que vai para o banco. */
export function hashUploadToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Comparação em tempo constante entre dois hashes hexadecimais. */
export function safeHashEquals(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

/**
 * Telefone normalizado (só dígitos) — usado como prova alternativa de posse
 * da imagem quando o cliente informa o WhatsApp no upload.
 */
export function normalizeReferenceUploadPhone(
  phone: string | null | undefined
): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 13) return null;
  return digits;
}
