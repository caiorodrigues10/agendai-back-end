import { describe, it, expect, beforeEach, vi } from "vitest";
import { verify } from "jsonwebtoken";
import auth from "@/config/auth";
import { AppError } from "@/shared/errors/AppError";
import { AdminAccountActionsController } from "./AdminAccountActionsController";
import { invalidateSubscriptionCache } from '@/shared/infra/http/middlewares/subscriptionAccessCache';

const prismaMock = vi.hoisted(() => ({
  barbershop: { findUnique: vi.fn(), update: vi.fn() },
  subscription: { findUnique: vi.fn(), update: vi.fn() },
  adminPlanGrant: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  plan: { findUnique: vi.fn() },
  user: { findFirst: vi.fn() },
  auditLog: { create: vi.fn() },
  adminNotification: { create: vi.fn() },
  blockedEntity: { findFirst: vi.fn(), create: vi.fn() },
  $transaction: vi.fn(),
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: prismaMock,
  Prisma: { TransactionClient: class {} },
}));
vi.mock('@/shared/infra/http/middlewares/subscriptionAccessCache', () => ({ invalidateSubscriptionCache: vi.fn().mockResolvedValue(undefined) }));

const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "22222222-2222-4222-8222-222222222222";
const REASON = "Motivo válido com mais de dez caracteres";

function makeShop(overrides: Record<string, unknown> = {}) {
  return {
    id: SHOP_ID,
    name: "Barbearia Central",
    cnpj: "12345678000199",
    active: true,
    approvalStatus: "PENDING",
    rejectionReason: null,
    createdAt: new Date('2026-01-01T12:00:00Z'),
    ...overrides,
  };
}

function makeRequest(body: Record<string, unknown> = {}) {
  return {
    params: { id: SHOP_ID },
    body: { reason: REASON, ...body },
    user: { id: "master-1", role: "MASTER_ADMIN" },
    ip: "127.0.0.1",
  };
}

function makeReply() {
  return { status: vi.fn().mockReturnThis(), send: vi.fn() } as never;
}

describe("AdminAccountActionsController", () => {
  let controller: AdminAccountActionsController;

  beforeEach(() => {
    controller = new AdminAccountActionsController();
    vi.clearAllMocks();
    prismaMock.auditLog.create.mockResolvedValue({});
    prismaMock.adminNotification.create.mockResolvedValue({});
    prismaMock.barbershop.update.mockResolvedValue({});
    prismaMock.subscription.update.mockResolvedValue({});
    prismaMock.adminPlanGrant.upsert.mockResolvedValue({});
    prismaMock.adminPlanGrant.update.mockResolvedValue({});
    prismaMock.blockedEntity.create.mockResolvedValue({});
    prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<void>) =>
      fn(prismaMock),
    );
  });

  it("suspend: inativa, audita antes/depois e cria notificação crítica", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());

    await controller.suspend(makeRequest() as never, makeReply());

    expect(prismaMock.barbershop.update).toHaveBeenCalledWith({
      where: { id: SHOP_ID },
      data: { active: false },
    });
    expect(invalidateSubscriptionCache).toHaveBeenCalledWith(SHOP_ID);
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "ACCOUNT_SUSPEND",
          resourceId: SHOP_ID,
          ipAddress: "127.0.0.1",
        }),
      }),
    );
    expect(prismaMock.adminNotification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: "ACCOUNT_ACTION" }),
      }),
    );
  });

  it("reactivate: limpa cache para reavaliar o acesso da conta", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop({ active: false }));

    await controller.reactivate(makeRequest() as never, makeReply());

    expect(prismaMock.barbershop.update).toHaveBeenCalledWith({
      where: { id: SHOP_ID },
      data: { active: true },
    });
    expect(invalidateSubscriptionCache).toHaveBeenCalledWith(SHOP_ID);
  });

  it("suspend: 409 quando a conta já está suspensa", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop({ active: false }));

    await expect(controller.suspend(makeRequest() as never, makeReply())).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(prismaMock.barbershop.update).not.toHaveBeenCalled();
  });

  it("suspend: motivo curto é rejeitado pelo schema", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    const request = { ...makeRequest(), body: { reason: "curto" } } as never;

    await expect(controller.suspend(request, makeReply())).rejects.toThrow();
    expect(prismaMock.barbershop.update).not.toHaveBeenCalled();
  });

  it("block: inativa, rejeita e registra o CNPJ bloqueado na transação", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.blockedEntity.findFirst.mockResolvedValue(null);

    await controller.block(makeRequest() as never, makeReply());

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(invalidateSubscriptionCache).toHaveBeenCalledWith(SHOP_ID);
    expect(prismaMock.blockedEntity.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: "CNPJ", value: "12345678000199", barbershopId: SHOP_ID }),
      }),
    );
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: "ACCOUNT_BLOCK" }) }),
    );
  });

  it("block: sem CNPJ devolve 400 e não mexe na conta", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop({ cnpj: null }));

    await expect(controller.block(makeRequest() as never, makeReply())).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("notifyOwner: cria comunicado interno ACCOUNT_ACTION e audita", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());

    const replyMock = { status: vi.fn().mockReturnThis(), send: vi.fn() };
    const replyMockSend = replyMock.send;
    const result = await controller.notifyOwner(makeRequest() as never, replyMock as never);

    expect(prismaMock.adminNotification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: "ACCOUNT_ACTION",
          message: REASON,
        }),
      }),
    );
    expect(result).toBeUndefined();
    expect(replyMockSend).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, data: expect.objectContaining({ notified: true }) }),
    );
  });

  it("extendTrial: 409 quando a assinatura não está em trial", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.subscription.findUnique.mockResolvedValue({
      id: "sub-1",
      status: "ACTIVE",
      endDate: new Date("2026-11-01T00:00:00.000Z"),
    });

    await expect(
      controller.extendTrial(
        { ...makeRequest(), body: { reason: REASON, days: 7 } } as never,
        makeReply(),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(prismaMock.subscription.update).not.toHaveBeenCalled();
  });

  it('extendTrial: adds to the existing future expiry, audits and invalidates access cache', async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.subscription.findUnique.mockResolvedValue({ id: 'trial-1', status: 'TRIALING', endDate: new Date('2099-01-01T12:00:00Z') });
    await controller.extendTrial(makeRequest({ days: 90 }) as never, makeReply());
    expect(prismaMock.subscription.update).toHaveBeenCalledWith({ where: { id: 'trial-1' }, data: { endDate: new Date('2099-04-01T12:00:00Z') } });
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'ACCOUNT_EXTEND_TRIAL' }) }));
    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    expect(invalidateSubscriptionCache).toHaveBeenCalledWith(SHOP_ID);
  });

  it('extendTrial: preserves the calendar days when no explicit trial expiry exists', async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop({ createdAt: new Date('2099-01-01T12:00:00Z') }));
    prismaMock.subscription.findUnique.mockResolvedValue({ id: 'trial-1', status: 'TRIALING', endDate: null });
    await controller.extendTrial(makeRequest({ days: 7 }) as never, makeReply());
    expect(prismaMock.subscription.update).toHaveBeenCalledWith({ where: { id: 'trial-1' }, data: { endDate: new Date('2099-02-07T12:00:00Z') } });
  });

  it('extendTrial: does not report success or invalidate cache when the transaction audit fails', async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.subscription.findUnique.mockResolvedValue({ id: 'trial-1', status: 'TRIALING', endDate: new Date('2099-01-01T12:00:00Z') });
    prismaMock.auditLog.create.mockRejectedValueOnce(new Error('Audit unavailable'));
    const send = vi.fn();
    const reply = { status: vi.fn().mockReturnThis(), send };
    await expect(controller.extendTrial(makeRequest({ days: 7 }) as never, reply as never)).rejects.toThrow('Audit unavailable');
    expect(invalidateSubscriptionCache).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('extendTrial: an expired trial receives the full requested days starting now', async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.subscription.findUnique.mockResolvedValue({ id: 'trial-1', status: 'TRIALING', endDate: new Date('2000-01-01T12:00:00Z') });
    const before = Date.now();
    await controller.extendTrial(makeRequest({ days: 7 }) as never, makeReply());
    const endDate = prismaMock.subscription.update.mock.calls[0][0].data.endDate as Date;
    expect(endDate.getTime()).toBeGreaterThanOrEqual(before + 7 * 86400000);
    expect(endDate.getTime()).toBeLessThanOrEqual(Date.now() + 7 * 86400000);
  });

  it("changePlan: 400 para plano inativo ou inexistente", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.plan.findUnique.mockResolvedValue(null);
    const planId = "33333333-3333-4333-8333-333333333333";

    await expect(
      controller.changePlan(
        { ...makeRequest(), body: { reason: REASON, planId } } as never,
        makeReply(),
      ),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(prismaMock.subscription.update).not.toHaveBeenCalled();
  });

  it("grantPlan: concede plano sem alterar assinatura ou criar cobrança", async () => {
    const planId = "33333333-3333-4333-8333-333333333333";
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.plan.findUnique.mockResolvedValue({ id: planId, name: "Pro", active: true });
    prismaMock.adminPlanGrant.findUnique.mockResolvedValue(null);

    await controller.grantPlan(
      { ...makeRequest(), body: { reason: REASON, planId } } as never,
      makeReply(),
    );

    expect(prismaMock.adminPlanGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { barbershopId: SHOP_ID },
        create: expect.objectContaining({
          barbershopId: SHOP_ID,
          planId,
          reason: REASON,
          grantedBy: "master-1",
        }),
      }),
    );
    expect(prismaMock.subscription.update).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "ACCOUNT_GRANT_PLAN" }),
      }),
    );
    expect(prismaMock.adminNotification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: expect.stringContaining("Plano concedido") }),
      }),
    );
    expect(invalidateSubscriptionCache).toHaveBeenCalledWith(SHOP_ID);
  });

  it("grantPlan: 409 quando já existe cortesia ativa", async () => {
    const planId = "33333333-3333-4333-8333-333333333333";
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.plan.findUnique.mockResolvedValue({ id: planId, name: "Pro", active: true });
    prismaMock.adminPlanGrant.findUnique.mockResolvedValue({
      planId,
      revokedAt: null,
    });

    await expect(
      controller.grantPlan(
        { ...makeRequest(), body: { reason: REASON, planId } } as never,
        makeReply(),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(prismaMock.adminPlanGrant.upsert).not.toHaveBeenCalled();
    expect(invalidateSubscriptionCache).not.toHaveBeenCalled();
  });

  it("revokePlan: remove cortesia, audita e invalida o cache de acesso", async () => {
    const planId = "33333333-3333-4333-8333-333333333333";
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.adminPlanGrant.findUnique.mockResolvedValue({
      id: "grant-1",
      planId,
      revokedAt: null,
      plan: { name: "Pro" },
    });

    await controller.revokePlan(makeRequest() as never, makeReply());

    expect(prismaMock.adminPlanGrant.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "grant-1" },
        data: expect.objectContaining({
          revokedBy: "master-1",
          revokedAt: expect.any(Date),
          revokeReason: REASON,
        }),
      }),
    );
    expect(prismaMock.subscription.update).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "ACCOUNT_REVOKE_PLAN" }),
      }),
    );
    expect(invalidateSubscriptionCache).toHaveBeenCalledWith(SHOP_ID);
  });

  it("revokePlan: 409 quando não existe cortesia ativa", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.adminPlanGrant.findUnique.mockResolvedValue(null);

    await expect(controller.revokePlan(makeRequest() as never, makeReply())).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(prismaMock.adminPlanGrant.update).not.toHaveBeenCalled();
    expect(invalidateSubscriptionCache).not.toHaveBeenCalled();
  });

  it("impersonate: emite JWT de 30min com imp=true para o dono ativo", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.user.findFirst.mockResolvedValue({
      id: OWNER_ID,
      name: "Dona Demo",
      email: "dona@demo.local",
      role: "OWNER",
      barbershopId: SHOP_ID,
      avatarUrl: null,
    });

    const replyMock = { status: vi.fn().mockReturnThis(), send: vi.fn() };
    await controller.impersonate(makeRequest() as never, replyMock as never);

    const sent = replyMock.send.mock.calls[0][0] as {
      data: { accessToken: string; expiresIn: number; user: { id: string; role: string } };
    };
    expect(sent.data.expiresIn).toBe(1800);
    expect(sent.data.user.role).toBe("OWNER");

    const decoded = verify(sent.data.accessToken, auth.secret) as {
      sub: string;
      imp?: boolean;
      exp: number;
    };
    expect(decoded.sub).toBe(OWNER_ID);
    expect(decoded.imp).toBe(true);
    expect(decoded.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(1800);
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: "ACCOUNT_IMPERSONATE" }) }),
    );
  });

  it("impersonate: 409 quando o salão não tem dono ativo", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop());
    prismaMock.user.findFirst.mockResolvedValue(null);

    await expect(controller.impersonate(makeRequest() as never, makeReply())).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(prismaMock.adminNotification.create).not.toHaveBeenCalled();
  });

  it("impersonate: 409 quando a conta está inativa", async () => {
    prismaMock.barbershop.findUnique.mockResolvedValue(makeShop({ active: false }));

    await expect(controller.impersonate(makeRequest() as never, makeReply())).rejects.toBeInstanceOf(AppError);
  });
});
