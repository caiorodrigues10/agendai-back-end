/// <reference types="vitest/globals" />

import { AddFiadoPaymentUseCase } from "./fiadoUseCases";
import type { IFiadoRepository } from "../repositories/IFiadoRepository";

function makeRepository(overrides: Partial<IFiadoRepository> = {}): IFiadoRepository {
  return {
    create: vi.fn(),
    findById: vi.fn(async () => ({
      id: "fiado-1",
      barbershopId: "shop-1",
      customerName: "Ana",
      whatsapp: "5511999999999",
      clientId: null,
      description: "Corte",
      originalAmount: 100,
      paidAmount: 100,
      remainingAmount: 0,
      creditAdjustedAmount: 0,
      origin: "MANUAL",
      status: "PAID",
      dueDate: null,
      notes: null,
      createdById: "owner-1",
      updatedById: null,
      createdAt: new Date("2026-10-27T12:00:00.000Z"),
      updatedAt: new Date("2026-10-27T12:00:00.000Z"),
      payments: [],
      isOverdue: false,
    })),
    list: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    addPayment: vi.fn(async () => ({
      id: "11111111-1111-4111-8111-111111111111",
      fiadoId: "fiado-1",
      amount: 60,
      paymentMethod: "pix",
      notes: null,
      registeredById: "owner-1",
      createdAt: new Date("2026-10-27T12:00:00.000Z"),
    })),
    getSummary: vi.fn(),
    ...overrides,
  } as IFiadoRepository;
}

describe("AddFiadoPaymentUseCase", () => {
  it("permite o retry idempotente depois que o primeiro pagamento quitou o fiado", async () => {
    const repository = makeRepository();
    const useCase = new AddFiadoPaymentUseCase(repository);
    const idempotencyKey = "11111111-1111-4111-8111-111111111111";

    const payment = await useCase.execute(
      {
        fiadoId: "fiado-1",
        barbershopId: "shop-1",
        amount: 60,
        paymentMethod: "pix",
        registeredById: "owner-1",
        idempotencyKey,
      },
      { role: "OWNER", barbershopId: "shop-1" }
    );

    expect(payment.id).toBe(idempotencyKey);
    expect(repository.addPayment).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey }));
  });

  it("recusa o retry de um fiado de outro salão antes de tocar no repositório", async () => {
    const repository = makeRepository();
    const useCase = new AddFiadoPaymentUseCase(repository);

    await expect(
      useCase.execute(
        {
          fiadoId: "fiado-1",
          barbershopId: "shop-2",
          amount: 60,
          registeredById: "owner-2",
          idempotencyKey: "11111111-1111-4111-8111-111111111111",
        },
        { role: "OWNER", barbershopId: "shop-2" }
      )
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(repository.addPayment).not.toHaveBeenCalled();
  });
});
