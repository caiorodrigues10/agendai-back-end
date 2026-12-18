import { AppError } from "@/shared/errors/AppError";
import type { AccessDecision } from "@/shared/services/accessPolicy";

/**
 * Mensagens de erro do assistente.
 *
 * Somente um código de negócio explicitamente registrado pode virar texto
 * livre. Qualquer `AppError` desconhecido — inclusive mensagens SQL, timeout,
 * URL com token ou caminho de stack — vira uma mensagem genérica. A mesma
 * mensagem segura é usada na resposta e na auditoria.
 */

const GENERIC_ERROR = "não consegui concluir agora";

/** Mensagem genérica exportada para o serviço distinguir caso real de falha interna. */
export const OWNER_BOT_GENERIC_ERROR = GENERIC_ERROR;

/**
 * Códigos de negócio autorizados a exibir uma mensagem específica.
 *
 * O texto é fixo por código: a mensagem original da exceção nunca é
 * reutilizada, portanto um erro técnico não pode vazar por acidentalmente
 * parecer "amigável".
 */
const SAFE_BUSINESS_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  OUT_OF_STOCK: "Estoque insuficiente deste item",
  PRODUCT_SKU_DUPLICATE: "Já existe um produto com este SKU neste salão.",
  PRODUCT_BARCODE_DUPLICATE: "Já existe um produto com este código neste salão.",
  PRODUCT_CODE_DUPLICATE: "Já existe um produto com este SKU ou código neste salão.",
};

function extractErrorCode(error: unknown): string | undefined {
  if (!(error instanceof AppError)) return undefined;
  if (error.code?.trim()) return error.code.trim();

  // Alguns erros legados carregam o payload { code, message } no texto.
  // O código ainda precisa existir no allowlist; a mensagem original é ignorada.
  const raw = error.message.trim();
  if (!raw.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(raw) as { code?: unknown };
    return typeof parsed.code === "string" && parsed.code.trim()
      ? parsed.code.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

/** Mensagem segura para exibir ao dono (e para registrar na auditoria). */
export function ownerBotErrorMessage(error: unknown): string {
  const code = extractErrorCode(error);
  if (!code) return GENERIC_ERROR;
  return SAFE_BUSINESS_ERROR_MESSAGES[code] ?? GENERIC_ERROR;
}

/** true somente quando a falha é um erro de negócio seguro e conhecido. */
export function isOwnerBotBusinessError(error: unknown): boolean {
  return ownerBotErrorMessage(error) !== GENERIC_ERROR;
}

/**
 * Mensagem padronizada por decisão de acesso (mesma fonte dos middlewares
 * HTTP — `shared/services/accessPolicy`). Não vaza status de assinatura
 * para quem não está vinculado: quem não tem vínculo nem chega aqui.
 */
export function ownerBotAccessMessage(
  decision: Extract<AccessDecision, { allowed: false }>
): string {
  switch (decision.code) {
    case "SUBSCRIPTION_REQUIRED":
      return (
        decision.message || "Seu plano não está ativo. Assine um plano para liberar o assistente."
      );
    case "CPF_BLOCKED":
      return (
        decision.message ||
        "Seu CPF está bloqueado por inadimplência. Regularize seu plano para continuar."
      );
    case "DASHBOARD_REQUIRED":
      return (
        "Seu plano não inclui relatórios e financeiro. Faça upgrade para o Pro " +
        "para liberar estas informações."
      );
    case "PRODUCTS_INVENTORY_REQUIRED":
      return (
        "Catálogo, estoque e vendas de produtos estão disponíveis no plano Pro. " +
        "Faça upgrade para liberar."
      );
    case "SHOP_INACTIVE":
      return "Este estabelecimento está inativo. Fale com o suporte para reativar.";
    case "SHOP_NOT_FOUND":
    case "OWNER_LINK_INVALID":
      return "Este número não está liberado para o assistente.";
    case "PERMISSION_DENIED":
      return "Você não tem permissão para esta ação.";
    default:
      return "Este número não está liberado para o assistente.";
  }
}
