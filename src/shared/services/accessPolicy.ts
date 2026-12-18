import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { TRIAL_DAYS } from "@/shared/constants/subscription";
import {
  SUBSCRIPTION_STATUS_CONFIG,
  SUBSCRIPTION_MESSAGES,
} from "@/shared/constants/subscriptionMessages";
import {
  shouldBlockOwnerCpfsOnDeniedAccess,
  subscriptionGrantsAccess,
} from "@/shared/utils/subscriptionAccess";
import { findActiveCpfBlock } from "@/shared/services/blockedEntityService";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";

/**
 * Política de acesso compartilhada.
 *
 * Fonte única das regras que os middlewares HTTP e o assistente de
 * WhatsApp aplicam: vínculo/OWNER/telefone, assinatura ou trial,
 * `adminPlanGrant`, CPF bloqueado, dashboard, capacidade de
 * produtos/estoque e permissão de domínio.
 *
 * Os middlewares viram adaptadores: traduzem a decisão em `AppError` com
 * o mesmo payload/status de sempre. O bot lê a decisão e responde com
 * mensagem curta (ver `ownerBotErrors.ts`).
 */

export type AccessDenialCode =
  | "SUBSCRIPTION_REQUIRED"
  | "SHOP_INACTIVE"
  | "SHOP_NOT_FOUND"
  | "CPF_BLOCKED"
  | "DASHBOARD_REQUIRED"
  | "PRODUCTS_INVENTORY_REQUIRED"
  | "OWNER_LINK_INVALID"
  | "PERMISSION_DENIED";

export type AccessDecision =
  | { allowed: true }
  | {
      allowed: false;
      code: AccessDenialCode;
      message: string;
      details?: {
        subscriptionStatus?: string | null;
        shouldBlockOwnerCpfs?: boolean;
      };
    };

export const ACCESS_ALLOWED: AccessDecision = { allowed: true };

function denied(
  code: AccessDenialCode,
  message: string,
  details?: { subscriptionStatus?: string | null; shouldBlockOwnerCpfs?: boolean }
): AccessDecision {
  return { allowed: false, code, message, ...(details ? { details } : {}) };
}

// ─── Assinatura ou trial (+ adminPlanGrant) ──────────────────────────────────

/**
 * Mesma regra do middleware `checkSubscription`: salão ativo, concessão de
 * plano do admin (`adminPlanGrant` não revogado) ou trial de `TRIAL_DAYS`
 * dias, ou assinatura que dá acesso.
 */
export async function evaluateSubscriptionAccess(barbershopId: string): Promise<AccessDecision> {
  const barbershop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: {
      id: true,
      createdAt: true,
      active: true,
      adminPlanGrant: {
        select: { revokedAt: true },
      },
      subscriptions: {
        select: {
          status: true,
          endDate: true,
          cancelDate: true,
          asaasCreditCardToken: true,
          plan: { select: { name: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });

  if (!barbershop || !barbershop.active) {
    return denied("SHOP_INACTIVE", "Salão inativo ou não encontrado");
  }

  if (barbershop.adminPlanGrant && !barbershop.adminPlanGrant.revokedAt) {
    return ACCESS_ALLOWED;
  }

  const now = new Date();
  const trialEnd = new Date(barbershop.createdAt);
  trialEnd.setDate(trialEnd.getDate() + TRIAL_DAYS);

  const subscription = barbershop.subscriptions[0];
  const access = subscriptionGrantsAccess(subscription, now, trialEnd);
  if (access.allowed) return ACCESS_ALLOWED;

  const statusMessage = subscription
    ? SUBSCRIPTION_STATUS_CONFIG[subscription.status]?.message
    : undefined;

  return {
    allowed: false,
    code: "SUBSCRIPTION_REQUIRED",
    message:
      statusMessage ??
      (subscription ? SUBSCRIPTION_MESSAGES.NO_SUBSCRIPTION : SUBSCRIPTION_MESSAGES.TRIAL_EXPIRED),
    details: {
      subscriptionStatus: subscription?.status ?? null,
      shouldBlockOwnerCpfs: shouldBlockOwnerCpfsOnDeniedAccess(subscription?.status),
    },
  };
}

// ─── CPF bloqueado ───────────────────────────────────────────────────────────

/** CPF do usuário não pode estar bloqueado (inadimplência). */
export async function evaluateUserCpfAccess(userId: string): Promise<AccessDecision> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { cpf: true },
  });
  if (!user?.cpf) return ACCESS_ALLOWED;

  const blocked = await findActiveCpfBlock(user.cpf);
  if (blocked) {
    return denied(
      "CPF_BLOCKED",
      "Seu CPF está bloqueado por inadimplência. Regularize seu plano para continuar."
    );
  }
  return ACCESS_ALLOWED;
}

// ─── Dashboard ───────────────────────────────────────────────────────────────

/**
 * Bloqueia relatórios/financeiro quando o plano efetivo tem
 * `hasDashboard = false` (regra do middleware `checkDashboardAccess`).
 */
export async function evaluateDashboardAccess(barbershopId: string): Promise<AccessDecision> {
  const barbershop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: {
      createdAt: true,
      adminPlanGrant: {
        select: {
          revokedAt: true,
          plan: { select: { hasDashboard: true, name: true } },
        },
      },
      subscriptions: {
        select: {
          status: true,
          plan: { select: { hasDashboard: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });

  if (!barbershop) return denied("SHOP_NOT_FOUND", "Salão não encontrado");

  const trialEnd = new Date(barbershop.createdAt);
  trialEnd.setDate(trialEnd.getDate() + TRIAL_DAYS);
  const grant = barbershop.adminPlanGrant;
  const sub = barbershop.subscriptions[0];
  const activeGrant = grant && !grant.revokedAt ? grant : null;
  if (!activeGrant && new Date() <= trialEnd) return ACCESS_ALLOWED;

  const effectivePlan = activeGrant?.plan ?? sub?.plan;
  const effectiveStatus = activeGrant ? "ACTIVE" : sub?.status;
  if (!effectivePlan || !effectiveStatus || !["ACTIVE", "TRIALING"].includes(effectiveStatus)) {
    return ACCESS_ALLOWED;
  }

  if (effectivePlan.hasDashboard === false) {
    return denied(
      "DASHBOARD_REQUIRED",
      "Seu plano não inclui dashboard de relatórios e financeiro. Faça upgrade para o Pro."
    );
  }
  return ACCESS_ALLOWED;
}

// ─── Produtos/estoque ────────────────────────────────────────────────────────

/** Capacidade de catálogo, estoque e vendas de produtos (plano Pro). */
export async function evaluateProductsInventoryAccess(
  barbershopId: string,
  role?: string
): Promise<AccessDecision> {
  if (role === "MASTER_ADMIN") return ACCESS_ALLOWED;

  const barbershop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: {
      createdAt: true,
      adminPlanGrant: {
        select: {
          revokedAt: true,
          plan: { select: { hasDashboard: true } },
        },
      },
      subscriptions: {
        select: { status: true, plan: { select: { hasDashboard: true } } },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });
  if (!barbershop) return denied("SHOP_NOT_FOUND", "Salão não encontrado");

  const grant = barbershop.adminPlanGrant;
  if (grant && !grant.revokedAt) {
    if (grant.plan.hasDashboard === false) {
      return denied(
        "PRODUCTS_INVENTORY_REQUIRED",
        "Catálogo, estoque e vendas de produtos estão disponíveis no plano Pro."
      );
    }
    return ACCESS_ALLOWED;
  }

  const trialEnd = new Date(barbershop.createdAt);
  trialEnd.setDate(trialEnd.getDate() + TRIAL_DAYS);
  if (new Date() <= trialEnd) return ACCESS_ALLOWED;

  const sub = barbershop.subscriptions[0];
  if (!sub || !["ACTIVE", "TRIALING"].includes(sub.status)) return ACCESS_ALLOWED;
  if (sub.plan.hasDashboard === false) {
    return denied(
      "PRODUCTS_INVENTORY_REQUIRED",
      "Catálogo, estoque e vendas de produtos estão disponíveis no plano Pro."
    );
  }
  return ACCESS_ALLOWED;
}

// ─── Vínculo do dono (puro) ──────────────────────────────────────────────────

export type OwnerLinkLike = {
  user?: { role?: string; active?: boolean } | null;
  barbershop?: { active?: boolean; whatsapp?: string | null } | null;
};

/**
 * Vínculo ativo: usuário OWNER ativo, estabelecimento ativo e telefone do
 * remetente igual ao cadastrado. Função pura (o remetente já chega
 * normalizado).
 */
export function evaluateOwnerLink(link: OwnerLinkLike, senderPhone: string): AccessDecision {
  if (link.user?.role !== "OWNER") {
    return denied("OWNER_LINK_INVALID", "Apenas o dono do estabelecimento pode usar o assistente.");
  }
  if (link.user?.active === false) {
    return denied("OWNER_LINK_INVALID", "O usuário dono não está ativo.");
  }
  if (link.barbershop?.active === false) {
    return denied("OWNER_LINK_INVALID", "Este estabelecimento está inativo.");
  }
  const shopPhone = normalizeWhatsAppPhone(link.barbershop?.whatsapp ?? "");
  if (!shopPhone || shopPhone !== senderPhone) {
    return denied(
      "OWNER_LINK_INVALID",
      "Este número não é o telefone cadastrado no estabelecimento."
    );
  }
  return ACCESS_ALLOWED;
}

// ─── Permissão de domínio (puro) ─────────────────────────────────────────────

/**
 * Permissão de domínio: OWNER e MASTER_ADMIN têm acesso total ao próprio
 * salão (mesma regra do middleware `requirePermission`).
 */
export function evaluateDomainPermission(role: string | undefined | null): AccessDecision {
  if (role === "OWNER" || role === "MASTER_ADMIN") return ACCESS_ALLOWED;
  return denied("PERMISSION_DENIED", "Você não tem permissão para esta ação.");
}

// ─── Adaptadores (lançam AppError como os middlewares de sempre) ─────────────

/** Lança `AppError` quando a decisão é de bloqueio (padrão dos middlewares). */
export function assertAccess(decision: AccessDecision): void {
  if (decision.allowed) return;
  throw accessError(decision);
}

export function accessError(decision: Extract<AccessDecision, { allowed: false }>): AppError {
  switch (decision.code) {
    case "SUBSCRIPTION_REQUIRED":
      return new AppError(
        JSON.stringify({
          code: "SUBSCRIPTION_REQUIRED",
          message: decision.message,
          ...(decision.details?.subscriptionStatus
            ? { subscriptionStatus: decision.details.subscriptionStatus }
            : {}),
        }),
        402
      );
    case "CPF_BLOCKED":
      return new AppError(JSON.stringify({ code: "CPF_BLOCKED", message: decision.message }), 403);
    case "DASHBOARD_REQUIRED":
      return new AppError(
        JSON.stringify({
          code: "DASHBOARD_REQUIRED",
          message: decision.message,
          upgradeHint: "pro",
        }),
        403
      );
    case "PRODUCTS_INVENTORY_REQUIRED":
      return new AppError(
        JSON.stringify({
          code: "PRODUCTS_INVENTORY_REQUIRED",
          message: decision.message,
          upgradeHint: "pro",
        }),
        403
      );
    case "SHOP_NOT_FOUND":
      return new AppError(decision.message, 404);
    case "SHOP_INACTIVE":
      return new AppError(decision.message, 403);
    case "OWNER_LINK_INVALID":
      return new AppError(decision.message, 403);
    case "PERMISSION_DENIED":
      return new AppError(decision.message, 403);
    default:
      return new AppError(decision.message, 403);
  }
}
