import { prisma } from "@/libs/prismaClient";
import { TRIAL_DAYS } from "@/shared/constants/subscription";
import {
  SUBSCRIPTION_MESSAGES,
  SUBSCRIPTION_STATUS_CONFIG,
} from "@/shared/constants/subscriptionMessages";
import { findActiveCpfBlock } from "@/shared/services/blockedEntityService";
import { isReusedTrialNumber } from "@/shared/services/trialNumberReuse";
import {
  shouldBlockOwnerCpfsOnDeniedAccess,
  subscriptionGrantsAccess,
} from "@/shared/utils/subscriptionAccess";

/**
 * Política de acesso do estabelecimento.
 *
 * Esta é a fonte única das regras que antes viviam isoladas nos middlewares
 * HTTP. O HTTP continua sendo apenas um adaptador: ele traduz a decisão para
 * `AppError`. Outros canais (como o assistente do dono no WhatsApp) chamam a
 * mesma política e podem presented uma decisão segura ao usuário.
 */

export type BarbershopAccessRequirement = "SUBSCRIPTION" | "DASHBOARD" | "PRODUCTS_INVENTORY";

export type BarbershopAccessErrorCode =
  | "SUBSCRIPTION_REQUIRED"
  | "CPF_BLOCKED"
  | "DASHBOARD_REQUIRED"
  | "PRODUCTS_INVENTORY_REQUIRED"
  | "BARBERSHOP_NOT_FOUND"
  | "BARBERSHOP_INACTIVE"
  | "USER_NOT_LINKED";

export type BarbershopAccessDecision =
  | { allowed: true }
  | {
      allowed: false;
      code: BarbershopAccessErrorCode;
      statusCode: number;
      /** Mensagem usada pelo HTTP, preservando o texto já conhecido do produto. */
      message: string;
      /** Mensagem curta e segura para canais conversacionais. */
      safeMessage: string;
      details?: Record<string, unknown>;
    };

export type BarbershopAccessSnapshot = {
  id: string;
  createdAt: Date;
  active: boolean;
  adminPlanGrant: {
    revokedAt: Date | null;
    plan: { name: string; hasDashboard: boolean };
  } | null;
  subscriptions: Array<{
    status: string;
    endDate: Date | null;
    cancelDate: Date | null;
    asaasCreditCardToken: string | null;
    plan: { name: string; hasDashboard: boolean };
  }>;
};

export const BARBERSHOP_ACCESS_SAFE_MESSAGES: Record<
  Exclude<
    BarbershopAccessErrorCode,
    "BARBERSHOP_NOT_FOUND" | "BARBERSHOP_INACTIVE" | "USER_NOT_LINKED"
  >,
  string
> = {
  SUBSCRIPTION_REQUIRED: "Seu plano não permite usar este recurso.",
  CPF_BLOCKED: "Seu CPF está bloqueado. Regularize o pagamento para continuar.",
  DASHBOARD_REQUIRED: "Seu plano não inclui dashboard. Faça upgrade para o Pro.",
  PRODUCTS_INVENTORY_REQUIRED: "Estoque e produtos estão disponíveis no plano Pro.",
};

function denied(
  code: BarbershopAccessErrorCode,
  statusCode: number,
  message: string,
  safeMessage = BARBERSHOP_ACCESS_SAFE_MESSAGES[
    code as keyof typeof BARBERSHOP_ACCESS_SAFE_MESSAGES
  ],
  details?: Record<string, unknown>
): BarbershopAccessDecision {
  return {
    allowed: false,
    code,
    statusCode,
    message,
    safeMessage: safeMessage ?? "Não consegui validar o acesso a este recurso.",
    ...(details ? { details } : {}),
  };
}

function calendarTrialEnd(createdAt: Date): Date {
  const end = new Date(createdAt);
  end.setDate(end.getDate() + TRIAL_DAYS);
  return end;
}

/** A assinatura ou o grant ativo libera o estabelecimento? */
export function evaluateSubscriptionAccess(
  snapshot: BarbershopAccessSnapshot,
  now = new Date()
): BarbershopAccessDecision {
  if (!snapshot.active) {
    return denied(
      "BARBERSHOP_INACTIVE",
      403,
      "Salão inativo ou não encontrado",
      "Este estabelecimento está inativo."
    );
  }

  if (snapshot.adminPlanGrant && !snapshot.adminPlanGrant.revokedAt) {
    return { allowed: true };
  }

  const subscription = snapshot.subscriptions[0];
  const access = subscriptionGrantsAccess(subscription, now, calendarTrialEnd(snapshot.createdAt));
  if (access.allowed) return { allowed: true };

  const statusMessage = subscription
    ? SUBSCRIPTION_STATUS_CONFIG[subscription.status]?.message
    : undefined;
  const message =
    statusMessage ??
    (subscription ? SUBSCRIPTION_MESSAGES.NO_SUBSCRIPTION : SUBSCRIPTION_MESSAGES.TRIAL_EXPIRED);

  return denied(
    "SUBSCRIPTION_REQUIRED",
    402,
    message,
    BARBERSHOP_ACCESS_SAFE_MESSAGES.SUBSCRIPTION_REQUIRED,
    subscription ? { subscriptionStatus: subscription.status } : undefined
  );
}

/** O plano efetivo libera dashboard/relatórios? */
export function evaluateDashboardAccess(
  snapshot: BarbershopAccessSnapshot,
  now = new Date()
): BarbershopAccessDecision {
  const trialEnd = calendarTrialEnd(snapshot.createdAt);
  const grant = snapshot.adminPlanGrant;
  const subscription = snapshot.subscriptions[0];
  const activeGrant = grant && !grant.revokedAt ? grant : null;

  if (!activeGrant && now <= trialEnd) return { allowed: true };

  const effectivePlan = activeGrant?.plan ?? subscription?.plan;
  const effectiveStatus = activeGrant ? "ACTIVE" : subscription?.status;
  if (!effectivePlan || !effectiveStatus || !["ACTIVE", "TRIALING"].includes(effectiveStatus)) {
    return { allowed: true };
  }

  if (effectivePlan.hasDashboard === false) {
    return denied(
      "DASHBOARD_REQUIRED",
      403,
      "Seu plano não inclui dashboard de relatórios e financeiro. Faça upgrade para o Pro.",
      BARBERSHOP_ACCESS_SAFE_MESSAGES.DASHBOARD_REQUIRED,
      { upgradeHint: "pro" }
    );
  }

  return { allowed: true };
}

/** Catálogo/estoque/vendas de produtos estão no plano efetivo? */
export function evaluateProductsInventoryAccess(
  snapshot: BarbershopAccessSnapshot,
  now = new Date()
): BarbershopAccessDecision {
  const grant = snapshot.adminPlanGrant;
  if (grant && !grant.revokedAt) {
    if (grant.plan.hasDashboard === false) {
      return denied(
        "PRODUCTS_INVENTORY_REQUIRED",
        403,
        "Catálogo, estoque e vendas de produtos estão disponíveis no plano Pro.",
        BARBERSHOP_ACCESS_SAFE_MESSAGES.PRODUCTS_INVENTORY_REQUIRED,
        { upgradeHint: "pro" }
      );
    }
    return { allowed: true };
  }

  if (now <= calendarTrialEnd(snapshot.createdAt)) return { allowed: true };

  const subscription = snapshot.subscriptions[0];
  if (!subscription || !["ACTIVE", "TRIALING"].includes(subscription.status)) {
    return { allowed: true };
  }

  if (subscription.plan.hasDashboard === false) {
    return denied(
      "PRODUCTS_INVENTORY_REQUIRED",
      403,
      "Catálogo, estoque e vendas de produtos estão disponíveis no plano Pro.",
      BARBERSHOP_ACCESS_SAFE_MESSAGES.PRODUCTS_INVENTORY_REQUIRED,
      { upgradeHint: "pro" }
    );
  }

  return { allowed: true };
}

/** O CPF do usuário está bloqueado? A mensagem segura nunca inclui detalhes internos. */
export async function evaluateActorCpfAccess(
  userId: string | null | undefined,
  role?: string | null
): Promise<BarbershopAccessDecision> {
  if (!userId || role === "MASTER_ADMIN") return { allowed: true };

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { cpf: true },
  });
  if (!user?.cpf) return { allowed: true };

  const blocked = await findActiveCpfBlock(user.cpf);
  if (!blocked) return { allowed: true };

  return denied(
    "CPF_BLOCKED",
    403,
    "Seu CPF está bloqueado por inadimplência. Regularize seu plano para continuar.",
    BARBERSHOP_ACCESS_SAFE_MESSAGES.CPF_BLOCKED,
    {
      reason: blocked.reason,
      blockedAt: blocked.blockedAt,
    }
  );
}

/** Snapshot mínimo usado pelas três regras de plano. */
export async function getBarbershopAccessSnapshot(
  barbershopId: string
): Promise<BarbershopAccessSnapshot | null> {
  return prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: {
      id: true,
      createdAt: true,
      active: true,
      adminPlanGrant: {
        select: {
          revokedAt: true,
          plan: { select: { name: true, hasDashboard: true } },
        },
      },
      subscriptions: {
        select: {
          status: true,
          endDate: true,
          cancelDate: true,
          asaasCreditCardToken: true,
          plan: { select: { name: true, hasDashboard: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });
}

/**
 * Avalia todos os requisitos de acesso de uma operação.
 *
 * A ordem é estável: CPF bloqueado, assinatura/trial/grant, dashboard e,
 * por último, produtos/estoque. `MASTER_ADMIN` ignora as regras de plano,
 * como nos middlewares HTTP.
 */
export async function evaluateBarbershopAccess(input: {
  barbershopId: string;
  userId?: string | null;
  role?: string | null;
  requirements?: BarbershopAccessRequirement[];
  now?: Date;
}): Promise<BarbershopAccessDecision> {
  const requirements: BarbershopAccessRequirement[] = input.requirements?.length
    ? input.requirements
    : ["SUBSCRIPTION"];
  const now = input.now ?? new Date();

  if (input.role === "MASTER_ADMIN") return { allowed: true };

  const cpf = await evaluateActorCpfAccess(input.userId, input.role);
  if (!cpf.allowed) return cpf;

  const snapshot = await getBarbershopAccessSnapshot(input.barbershopId);
  if (!snapshot) {
    return denied(
      "BARBERSHOP_NOT_FOUND",
      404,
      "Salão não encontrado",
      "Este estabelecimento não foi encontrado."
    );
  }

  if (requirements.includes("SUBSCRIPTION")) {
    const subscription = evaluateSubscriptionAccess(snapshot, now);
    if (!subscription.allowed) return subscription;
    // Só os robôs passam por aqui: conta nova não renova o teste do mesmo número.
    if (await isReusedTrialNumber(input.barbershopId, now)) {
      return denied(
        "SUBSCRIPTION_REQUIRED",
        402,
        "Este número já usou o teste grátis.",
        "Este número já usou o teste grátis. Assine um plano para usar o assistente por aqui."
      );
    }
  }

  if (requirements.includes("DASHBOARD")) {
    const dashboard = evaluateDashboardAccess(snapshot, now);
    if (!dashboard.allowed) return dashboard;
  }

  if (requirements.includes("PRODUCTS_INVENTORY")) {
    const inventory = evaluateProductsInventoryAccess(snapshot, now);
    if (!inventory.allowed) return inventory;
  }

  return { allowed: true };
}

/** A assinatura recusada deve bloquear também os CPFs dos owners? */
export function shouldBlockOwnerCpfsForDecision(
  decision: BarbershopAccessDecision,
  subscriptionStatus?: string | null
): boolean {
  if (decision.allowed || decision.code !== "SUBSCRIPTION_REQUIRED") return false;
  const status = subscriptionStatus ?? (decision.details?.subscriptionStatus as string | undefined);
  return shouldBlockOwnerCpfsOnDeniedAccess(status);
}
