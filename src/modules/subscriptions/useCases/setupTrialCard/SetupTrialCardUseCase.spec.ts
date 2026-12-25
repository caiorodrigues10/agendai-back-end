/// <reference types="vitest/globals" />
import { SetupTrialCardUseCase } from './SetupTrialCardUseCase';

const invalidateSubscriptionCacheMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const prismaMock = vi.hoisted(() => ({
  barbershop: { findUnique: vi.fn() },
  plan: { findFirst: vi.fn() },
  user: { findUnique: vi.fn() },
  subscription: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
}));

vi.mock('@/libs/prismaClient', () => ({ prisma: prismaMock }));
vi.mock('@/shared/infra/http/middlewares/subscriptionAccessCache', () => ({
  invalidateSubscriptionCache: invalidateSubscriptionCacheMock,
}));

describe('SetupTrialCardUseCase access cache', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.barbershop.findUnique.mockResolvedValue({
      id: 'shop-1',
      name: 'Barbearia Teste',
      createdAt: new Date(),
      whatsapp: null,
      adminPlanGrant: null,
    });
    prismaMock.plan.findFirst.mockResolvedValue({ id: 'plan-1' });
    prismaMock.user.findUnique.mockResolvedValue({
      name: 'Dono',
      email: 'owner@example.com',
      cpf: '12345678901',
    });
    prismaMock.subscription.findUnique.mockResolvedValue({
      id: 'sub-1',
      status: 'PAST_DUE',
      asaasCreditCardToken: null,
    });
    prismaMock.subscription.update.mockResolvedValue({ id: 'sub-1' });
  });

  it('limpa o bloqueio quando atualiza a assinatura antes de tokenizar o cartão', async () => {
    const asaasService = {
      ensureCustomer: vi.fn().mockResolvedValue('customer-1'),
      tokenizeCreditCard: vi.fn().mockRejectedValue(new Error('Tokenização indisponível')),
    };
    const useCase = new SetupTrialCardUseCase(asaasService as never);

    await expect(
      useCase.execute(
        {
          planId: 'plan-1',
          payerEmail: 'owner@example.com',
          payerIdentification: { type: 'CPF', number: '12345678901' },
          asaasCreditCard: {
            holderName: 'Dono',
            number: '4111111111111111',
            expiryMonth: '12',
            expiryYear: '2030',
            ccv: '123',
            postalCode: '01310100',
            addressNumber: '100',
            phone: '11999999999',
          },
          remoteIp: '127.0.0.1',
        },
        { id: 'owner-1', role: 'OWNER', barbershopId: 'shop-1' },
      ),
    ).rejects.toThrow('Tokenização indisponível');

    expect(invalidateSubscriptionCacheMock).toHaveBeenCalledWith('shop-1');
    expect(invalidateSubscriptionCacheMock.mock.invocationCallOrder[0]).toBeLessThan(
      asaasService.tokenizeCreditCard.mock.invocationCallOrder[0],
    );
  });

  it('exige salão explícito do administrador antes de chamar o provedor de pagamento', async () => {
    const asaasService = { ensureCustomer: vi.fn() };
    const useCase = new SetupTrialCardUseCase(asaasService as never);
    await expect(useCase.execute({} as never, { id: 'admin-1', role: 'MASTER_ADMIN' }))
      .rejects.toThrow('barbershopId é obrigatório');
    expect(asaasService.ensureCustomer).not.toHaveBeenCalled();
  });
});
