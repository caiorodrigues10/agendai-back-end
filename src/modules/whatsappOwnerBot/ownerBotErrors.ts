import { AppError } from "@/shared/errors/AppError";

export type OwnerBotSafeError = {
  code?: string;
  message: string;
  statusCode?: number;
};

const SAFE_CODE_MESSAGES: Record<string, string> = {
  SUBSCRIPTION_REQUIRED: "Seu plano não permite usar este recurso.",
  CPF_BLOCKED: "Seu CPF está bloqueado. Regularize o pagamento para continuar.",
  DASHBOARD_REQUIRED: "Seu plano não inclui dashboard. Faça upgrade para o Pro.",
  PRODUCTS_INVENTORY_REQUIRED: "Estoque e produtos estão disponíveis no plano Pro.",
  OFFERS_NOT_AVAILABLE: "Ofertas não estão disponíveis para este segmento.",
  SEGMENT_FEATURE_UNAVAILABLE: "Este recurso não está disponível para o segmento.",
  IMPORT_QUOTA_EXCEEDED: "Limite de importações por hora atingido. Tente mais tarde.",
  IMPORT_ALREADY_ACTIVE:
    "Já existe uma importação em andamento. Conclua ou cancele antes de enviar outro arquivo.",
};

const GENERIC_ERROR_MESSAGE = "Não consegui concluir agora. Tente novamente.";
const GENERIC_BUSINESS_ERROR_MESSAGE = "Não consegui concluir esta ação.";

function parseAppErrorPayload(error: AppError): {
  code?: string;
  message?: string;
} {
  if (error.code) return { code: error.code, message: error.message };

  const raw = error.message.trim();
  if (!raw.startsWith("{")) return {};
  try {
    const parsed = JSON.parse(raw) as { code?: unknown; message?: unknown };
    return {
      ...(typeof parsed.code === "string" ? { code: parsed.code } : {}),
      ...(typeof parsed.message === "string" ? { message: parsed.message } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Converte qualquer erro em uma mensagem segura para o dono.
 *
 * Stack, SQL, provider e detalhes internos nunca chegam ao WhatsApp. Um
 * `AppError` 4xx continua útil porque representa uma regra de negócio; erros
 * desconhecidos ou 5xx recebem uma mensagem genérica.
 */
export function toSafeOwnerBotError(error: unknown): OwnerBotSafeError {
  if (!(error instanceof AppError)) {
    return { message: GENERIC_ERROR_MESSAGE };
  }

  const payload = parseAppErrorPayload(error);
  const code = payload.code;
  if (code && SAFE_CODE_MESSAGES[code]) {
    return { code, message: SAFE_CODE_MESSAGES[code], statusCode: error.statusCode };
  }

  if (error.statusCode >= 500) {
    return {
      message: GENERIC_ERROR_MESSAGE,
      statusCode: error.statusCode,
    };
  }

  // Um AppError 4xx sem código allowlisted pode conter detalhe interno de
  // provider, regra ou banco. O owner recebe apenas uma recusa genérica.
  return {
    message: GENERIC_BUSINESS_ERROR_MESSAGE,
    statusCode: error.statusCode,
  };
}
