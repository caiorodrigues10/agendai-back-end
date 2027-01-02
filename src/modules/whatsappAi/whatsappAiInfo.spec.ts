import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    appointment: { findMany: vi.fn() },
    taxInvoice: { findMany: vi.fn() },
    appointmentPolicy: { findUnique: vi.fn() },
    appointmentDeposit: { findMany: vi.fn() },
    voucher: { findMany: vi.fn() },
    serviceCombo: { findMany: vi.fn() },
    service: { findMany: vi.fn() },
    barbershop: { findUnique: vi.fn() },
    queueItem: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(async () => []) },
    loyaltyProgram: { findUnique: vi.fn() },
    loyaltyAccount: { findUnique: vi.fn() },
    loyaltyLedgerEntry: { findMany: vi.fn() },
    salonClient: { findFirst: vi.fn() },
    product: { findMany: vi.fn() },
    productReservation: { groupBy: vi.fn() },
  },
}));

import { prisma } from "@/libs/prismaClient";
import { prismaInfoGateway } from "./whatsappAiInfo";

const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const PHONE = "5511999999999";
const NOW = new Date("2026-12-17T15:00:00Z");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = prisma as any;

describe("prismaInfoGateway", () => {
  beforeEach(() => vi.clearAllMocks());

  describe("invoices", () => {
    it("só busca notas autorizadas de agendamentos do mesmo salão e telefone", async () => {
      db.appointment.findMany.mockResolvedValue([{ id: "apt-1" }]);
      db.taxInvoice.findMany.mockResolvedValue([
        { number: "9", pdfUrl: "https://n/9.pdf", issuedAt: NOW, serviceValue: "80.00" },
        { number: "8", pdfUrl: null, issuedAt: NOW, serviceValue: "10.00" },
      ]);

      const result = await prismaInfoGateway.invoices(SHOP_ID, PHONE);

      expect(db.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { barbershopId: SHOP_ID, whatsapp: { in: ["5511999999999", "11999999999"] } },
        })
      );
      expect(db.taxInvoice.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            barbershopId: SHOP_ID,
            status: "AUTHORIZED",
            appointmentId: { in: ["apt-1"] },
          }),
        })
      );
      expect(result).toEqual([
        { number: "9", pdfUrl: "https://n/9.pdf", issuedAt: NOW, value: 80 },
      ]);
    });

    it("sem agendamento do telefone, nem consulta notas", async () => {
      db.appointment.findMany.mockResolvedValue([]);
      expect(await prismaInfoGateway.invoices(SHOP_ID, PHONE)).toEqual([]);
      expect(db.taxInvoice.findMany).not.toHaveBeenCalled();
    });
  });

  describe("pix", () => {
    it("traz a chave e só os sinais pendentes do telefone", async () => {
      db.appointmentPolicy.findUnique.mockResolvedValue({
        depositPixKey: " pix@x.com ",
        depositInstructions: null,
      });
      db.appointmentDeposit.findMany.mockResolvedValue([
        {
          expectedAmount: "30.00",
          expiresAt: new Date("2026-12-18T12:00:00Z"),
          appointment: {
            date: new Date("2026-12-20T00:00:00Z"),
            time: "10:00",
            service: { name: "Corte" },
          },
        },
      ]);

      const info = await prismaInfoGateway.pix(SHOP_ID, PHONE, NOW);

      expect(db.appointmentDeposit.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            barbershopId: SHOP_ID,
            status: "PENDING",
            expiresAt: { gt: NOW },
            appointment: expect.objectContaining({
              whatsapp: { in: ["5511999999999", "11999999999"] },
            }),
          }),
        })
      );
      expect(info.pixKey).toBe("pix@x.com");
      expect(info.pendingDeposits).toEqual([
        {
          amount: 30,
          expiresAt: new Date("2026-12-18T12:00:00Z"),
          appointmentDate: "2026-12-20",
          appointmentTime: "10:00",
          serviceName: "Corte",
        },
      ]);
    });
  });

  describe("offers", () => {
    const base = {
      name: "Promo",
      description: null,
      code: null,
      type: "PERCENT",
      value: "10",
      scope: "ALL",
      targetIds: [],
      applicableServiceIds: null,
      state: "ACTIVE",
      isActive: true,
      weekdays: [],
      startMinutes: null,
      endMinutes: null,
      firstAppointmentOnly: false,
      channels: [],
      minPurchase: null,
      maxUses: null,
      usedCount: 0,
      startAt: new Date("2026-12-01T00:00:00Z"),
      endAt: new Date("2026-12-31T00:00:00Z"),
    };

    it("mostra só promoções ativas e públicas", async () => {
      db.voucher.findMany.mockResolvedValue([
        { ...base, name: "Ativa" },
        { ...base, name: "Rascunho", state: "DRAFT" },
        { ...base, name: "Pausada", state: "PAUSED" },
        { ...base, name: "Esgotada", maxUses: 5, usedCount: 5 },
        { ...base, name: "Só dono", channels: ["OWNER"] },
        { ...base, name: "Pública", channels: ["PUBLIC"], code: "PUB10" },
      ]);
      db.serviceCombo.findMany.mockResolvedValue([
        { name: "Combo fixo", comboPrice: 85, discountPercent: null },
        { name: "Combo %", comboPrice: 0, discountPercent: 15 },
      ]);

      const offers = await prismaInfoGateway.offers(SHOP_ID, NOW);

      expect(db.voucher.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ barbershopId: SHOP_ID, deletedAt: null }),
        })
      );
      expect(offers.promotions.map((p) => p.name)).toEqual(["Ativa", "Pública"]);
      expect(offers.promotions[1].code).toBe("PUB10");
      expect(offers.combos).toEqual([
        { name: "Combo fixo", price: 85 },
        { name: "Combo %", price: null },
      ]);
    });

    it("resolve o nome dos serviços da promoção", async () => {
      db.voucher.findMany.mockResolvedValue([{ ...base, scope: "SERVICES", targetIds: ["svc-1"] }]);
      db.serviceCombo.findMany.mockResolvedValue([]);
      db.service.findMany.mockResolvedValue([{ id: "svc-1", name: "Corte de cabelo" }]);

      const offers = await prismaInfoGateway.offers(SHOP_ID, NOW);

      expect(db.service.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { barbershopId: SHOP_ID, id: { in: ["svc-1"] } } })
      );
      expect(offers.promotions[0].serviceNames).toEqual(["Corte de cabelo"]);
      expect(offers.promotions[0].allServices).toBe(false);
    });
  });

  describe("queue", () => {
    it("salão só com agenda não tem fila", async () => {
      db.barbershop.findUnique.mockResolvedValue({ operationMode: "APPOINTMENTS_ONLY" });
      expect(await prismaInfoGateway.queue(SHOP_ID, PHONE)).toEqual({
        enabled: false,
        waitingCount: 0,
        mine: null,
      });
      expect(db.queueItem.findFirst).not.toHaveBeenCalled();
    });

    it("calcula a posição pela ordem de chegada", async () => {
      db.barbershop.findUnique.mockResolvedValue({ operationMode: "QUEUE_ONLY" });
      const joinedAt = new Date("2026-12-17T14:00:00Z");
      // 1ª chamada: total aguardando; 2ª: quantos estão na frente.
      db.queueItem.count.mockResolvedValueOnce(5).mockResolvedValueOnce(2);
      db.queueItem.findFirst.mockResolvedValue({
        id: "q-3",
        status: "WAITING",
        joinedAt,
        estimatedStartAt: null,
        service: { name: "Barba" },
      });

      const info = await prismaInfoGateway.queue(SHOP_ID, PHONE);

      expect(db.queueItem.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            barbershopId: SHOP_ID,
            whatsapp: { in: ["5511999999999", "11999999999"] },
            archivedAt: null,
          }),
        })
      );
      expect(db.queueItem.count).toHaveBeenLastCalledWith({
        where: expect.objectContaining({
          barbershopId: SHOP_ID,
          status: "WAITING",
          OR: [{ joinedAt: { lt: joinedAt } }, { joinedAt, id: { lt: "q-3" } }],
        }),
      });
      expect(info.waitingCount).toBe(5);
      expect(info.mine).toMatchObject({ status: "WAITING", position: 3, serviceName: "Barba" });
    });

    it("cliente fora da fila", async () => {
      db.barbershop.findUnique.mockResolvedValue({ operationMode: "HYBRID" });
      db.queueItem.count.mockResolvedValue(2);
      db.queueItem.findFirst.mockResolvedValue(null);
      expect(await prismaInfoGateway.queue(SHOP_ID, PHONE)).toEqual({
        enabled: true,
        waitingCount: 2,
        mine: null,
      });
    });
  });

  describe("loyalty", () => {
    it("programa inativo não consulta o cliente", async () => {
      db.loyaltyProgram.findUnique.mockResolvedValue({ isActive: false, config: {} });
      const info = await prismaInfoGateway.loyalty(SHOP_ID, PHONE);
      expect(info.programActive).toBe(false);
      expect(db.salonClient.findFirst).not.toHaveBeenCalled();
    });

    it("calcula recompensas disponíveis, visitas restantes e cashback", async () => {
      db.loyaltyProgram.findUnique.mockResolvedValue({
        isActive: true,
        config: { visitsRequired: 10, rewardDescription: "Corte grátis", cashbackEnabled: true },
      });
      db.salonClient.findFirst.mockResolvedValue({ id: "client-1" });
      db.loyaltyAccount.findUnique.mockResolvedValue({
        id: "acc-1",
        totalVisits: 23,
        rewardCount: 1,
      });
      db.loyaltyLedgerEntry.findMany.mockResolvedValue([
        { type: "CASHBACK_EARNED", metadata: { amount: 10 } },
        { type: "CASHBACK_EARNED", metadata: { amount: 5.5 } },
        { type: "CASHBACK_REDEEMED", metadata: { amount: 3 } },
      ]);

      const info = await prismaInfoGateway.loyalty(SHOP_ID, PHONE);

      expect(db.salonClient.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { barbershopId: SHOP_ID, normalizedWhatsapp: "11999999999" },
        })
      );
      expect(info).toMatchObject({
        programActive: true,
        clientFound: true,
        totalVisits: 23,
        rewardsAvailable: 1,
        visitsToNextReward: 7,
        cashbackBalance: 12.5,
        rewardDescription: "Corte grátis",
      });
    });

    it("telefone fora do CRM", async () => {
      db.loyaltyProgram.findUnique.mockResolvedValue({ isActive: true, config: {} });
      db.salonClient.findFirst.mockResolvedValue(null);
      expect((await prismaInfoGateway.loyalty(SHOP_ID, PHONE)).clientFound).toBe(false);
    });
  });

  describe("products", () => {
    it("desconta as reservas abertas do estoque", async () => {
      db.product.findMany.mockResolvedValue([
        {
          id: "p1",
          name: "Pomada",
          description: null,
          salePrice: 45,
          stockQty: 5,
          trackStock: true,
          unitLabel: "unidade",
        },
        {
          id: "p2",
          name: "Serviço extra",
          description: null,
          salePrice: 10,
          stockQty: 0,
          trackStock: false,
          unitLabel: "unidade",
        },
      ]);
      db.productReservation.groupBy.mockResolvedValue([{ productId: "p1", _sum: { quantity: 2 } }]);

      const products = await prismaInfoGateway.products(SHOP_ID, NOW, "America/Sao_Paulo");

      expect(db.product.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            barbershopId: SHOP_ID,
            active: true,
            type: { in: ["RETAIL", "BOTH"] },
          }),
        })
      );
      expect(db.productReservation.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            barbershopId: SHOP_ID,
            status: "RESERVED",
            expiresAt: { gt: NOW },
          }),
        })
      );
      expect(products.map((p) => [p.name, p.available])).toEqual([
        ["Pomada", 3],
        ["Serviço extra", null],
      ]);
    });
  });

  describe("upcomingAppointments", () => {
    it("traz só os próximos horários confirmados do telefone", async () => {
      db.appointment.findMany.mockResolvedValue([
        { date: new Date("2026-12-20T00:00:00Z"), time: "10:00", service: { name: "Corte" } },
      ]);
      const result = await prismaInfoGateway.upcomingAppointments(
        SHOP_ID,
        PHONE,
        "America/Sao_Paulo"
      );

      expect(db.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            barbershopId: SHOP_ID,
            whatsapp: { in: ["5511999999999", "11999999999"] },
            status: { in: ["CONFIRMED", "CHECKED_IN"] },
          }),
        })
      );
      expect(result).toEqual([{ date: "2026-12-20", time: "10:00", serviceName: "Corte" }]);
    });
  });
});
