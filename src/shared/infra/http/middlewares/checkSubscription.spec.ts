import type { FastifyReply, FastifyRequest } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  findActiveCpfBlock: vi.fn(),
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    user: {
      findUnique: mocks.findUser,
    },
  },
}));

vi.mock("@/shared/services/blockedEntityService", () => ({
  findActiveCpfBlock: mocks.findActiveCpfBlock,
}));

vi.mock("@/modules/subscriptions/utils/checkBarbershopAccess", () => ({
  blockOwnerCpfs: vi.fn(),
}));

vi.mock("./subscriptionAccessCache", () => ({
  getCachedAccess: vi.fn(),
  setCachedAccess: vi.fn(),
  invalidateSubscriptionCache: vi.fn(),
}));

vi.mock("@/shared/utils/planUtils", () => ({
  getAvailablePlans: vi.fn(),
}));

import { AppError } from "@/shared/errors/AppError";
import { evaluateActorCpfAccess } from "@/shared/services/barbershopAccessPolicy";
import { checkSubscription } from "./checkSubscription";

const REASON = "Assinatura da barbearia expirada sem renovação.";
const BLOCKED_AT = new Date("2026-12-17T12:00:00.000Z");

function makeRequest(): FastifyRequest {
  return {
    user: {
      id: "user-1",
      role: "OWNER",
      barbershopId: "shop-1",
    },
    log: {
      warn: vi.fn(),
    },
  } as unknown as FastifyRequest;
}

describe("checkSubscription — contrato CPF_BLOCKED", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findUser.mockResolvedValue({ cpf: "12345678909" });
    mocks.findActiveCpfBlock.mockResolvedValue({
      reason: REASON,
      blockedAt: BLOCKED_AT,
      notes: "observação interna",
    });
  });

  it("preserva os detalhes HTTP na decisão sem contaminar a mensagem do WhatsApp", async () => {
    const decision = await evaluateActorCpfAccess("user-1", "OWNER");

    expect(decision.allowed).toBe(false);
    if (decision.allowed) throw new Error("esperava acesso negado");

    expect(decision.details).toEqual({
      reason: REASON,
      blockedAt: BLOCKED_AT,
    });
    expect(decision.details).not.toHaveProperty("notes");
    expect(decision.safeMessage).toBe(
      "Seu CPF está bloqueado. Regularize o pagamento para continuar."
    );
    expect(decision.safeMessage).not.toContain(REASON);
    expect(decision.safeMessage).not.toContain(BLOCKED_AT.toISOString());
  });

  it("serializa somente os detalhes HTTP seguros", async () => {
    const error = await checkSubscription(makeRequest(), {} as FastifyReply).then(
      () => null,
      (caught: unknown) => caught
    );

    expect(error).toBeInstanceOf(AppError);
    if (!(error instanceof AppError)) throw new Error("esperava AppError");

    const payload = JSON.parse(error.message) as Record<string, unknown>;
    expect(payload).toEqual({
      code: "CPF_BLOCKED",
      message: "Seu CPF está bloqueado por inadimplência. Regularize seu plano para continuar.",
      reason: REASON,
      blockedAt: BLOCKED_AT.toISOString(),
    });
    expect(payload).not.toHaveProperty("notes");
    expect(payload).not.toHaveProperty("safeMessage");
  });
});
