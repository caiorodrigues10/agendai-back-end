/// <reference types="vitest/globals" />

import { agendaCommands } from "./agendaCommands";
import { financialCommands } from "./financialCommands";
import { marketingCommands } from "./marketingCommands";
import { operationCommands } from "./operationCommands";
import { serviceCommands } from "./serviceCommands";
import type { OwnerBotCommandContext, OwnerBotEntities } from "./types";

const SHOP = "shop-1";
const ACTOR = {
  userId: "owner-1",
  role: "OWNER",
  barbershopId: SHOP,
  permissions: [],
};
const OPERATION_ID = "11111111-1111-4111-8111-111111111111";

function makeContext(actions: Record<string, unknown>, confirmed = true): OwnerBotCommandContext {
  return {
    actor: ACTOR,
    actions,
    confirmed,
    operationId: OPERATION_ID,
    now: new Date("2026-10-27T12:00:00.000Z"),
    timezone: "America/Sao_Paulo",
    labels: {
      client: "cliente",
      clientPlural: "clientes",
      service: "serviço",
      servicePlural: "serviços",
      professional: "profissional",
      professionalPlural: "profissionais",
      queue: "fila",
      staff: "equipe",
      appointment: "horário",
      shopNoun: "salão",
      ticketUnit: "atendimento",
    },
  } as unknown as OwnerBotCommandContext;
}

function fiado(overrides: Record<string, unknown> = {}) {
  return {
    id: "fiado-1",
    barbershopId: SHOP,
    customerName: "Maria",
    whatsapp: "5511999999999",
    clientId: null,
    description: "Corte",
    originalAmount: 100,
    paidAmount: 0,
    remainingAmount: 100,
    creditAdjustedAmount: 0,
    origin: "MANUAL",
    status: "PENDING",
    dueDate: null,
    notes: null,
    createdById: ACTOR.userId,
    updatedById: null,
    createdAt: new Date("2026-10-20T12:00:00.000Z"),
    updatedAt: new Date("2026-10-20T12:00:00.000Z"),
    payments: [],
    isOverdue: false,
    ...overrides,
  };
}

function client(overrides: Record<string, unknown> = {}) {
  return {
    id: "client-1",
    name: "Maria",
    whatsapp: "5511999999999",
    ...overrides,
  };
}

describe("comandos financeiros — resolução de fiado", () => {
  it("não escolhe silenciosamente quando dois fiados têm o mesmo nome", async () => {
    const addFiadoPayment = vi.fn();
    const actions = {
      listFiados: vi.fn(async () => [
        fiado({ id: "fiado-1", description: "Corte" }),
        fiado({ id: "fiado-2", description: "Barba" }),
      ]),
      addFiadoPayment,
    };
    const command = financialCommands.find((item) => item.id === "fin.fiado.payment")!;

    const outcome = await command.run(makeContext(actions, false), {
      raw: "",
      clientName: "Maria",
    } as OwnerBotEntities);

    expect(outcome.list?.kind).toBe("FIADOS");
    expect(outcome.list?.items.map((item) => item.id)).toEqual(["fiado-1", "fiado-2"]);
    expect(addFiadoPayment).not.toHaveBeenCalled();
  });

  it("usa o fiado selecionado por id, mesmo fora da página listada", async () => {
    const listFiados = vi.fn(async () => []);
    const getFiado = vi.fn(async () => fiado({ id: "fiado-50" }));
    const addFiadoPayment = vi.fn(async () => ({}));
    const actions = { listFiados, getFiado, addFiadoPayment };
    const command = financialCommands.find((item) => item.id === "fin.fiado.payment")!;

    await command.run(makeContext(actions), {
      raw: "maria pagou 50 do fiado no pix",
      fiadoId: "fiado-50",
      clientName: "Maria",
      amount: 50,
    } as OwnerBotEntities);

    expect(listFiados).not.toHaveBeenCalled();
    expect(getFiado).toHaveBeenCalledWith("fiado-50", ACTOR);
    expect(addFiadoPayment).toHaveBeenCalledWith(
      expect.objectContaining({ fiadoId: "fiado-50", amount: 50 }),
      ACTOR
    );
  });

  it("a cobrança também preserva o id selecionado", async () => {
    const chargeFiado = vi.fn(async () => ({ queued: true, skipped: false }));
    const actions = {
      listFiados: vi.fn(async () => []),
      getFiado: vi.fn(async () => fiado({ id: "fiado-50" })),
      chargeFiado,
    };
    const command = financialCommands.find((item) => item.id === "fin.fiado.charge")!;

    await command.run(makeContext(actions), { raw: "", fiadoId: "fiado-50" } as OwnerBotEntities);

    expect(chargeFiado).toHaveBeenCalledWith("fiado-50", {}, ACTOR, OPERATION_ID);
  });
});

describe("comandos de serviços — ambiguidade", () => {
  it("não escolhe silenciosamente quando dois serviços têm o mesmo nome", async () => {
    const actions = {
      listServices: vi.fn(async () => [
        { id: "service-1", name: "Corte", price: 40, avgTimeMinutes: 30 },
        { id: "service-2", name: "Corte", price: 50, avgTimeMinutes: 30 },
      ]),
    };
    const command = serviceCommands.find((item) => item.id === "service.list")!;

    const outcome = await command.run(makeContext(actions), {
      raw: "",
      serviceName: "Corte",
    } as OwnerBotEntities);

    expect(outcome.list?.kind).toBe("SERVICES");
    expect(outcome.list?.items.map((item) => item.id)).toEqual(["service-1", "service-2"]);
  });
});

describe("comandos de marketing — pedido de avaliação", () => {
  it("lista clientes ambíguos e não envia", async () => {
    const sendToShopClient = vi.fn();
    const actions = {
      listClients: vi.fn(async () => [client(), client({ id: "client-2" })]),
      sendToShopClient,
    };
    const command = marketingCommands.find((item) => item.id === "rep.request")!;

    const outcome = await command.run(makeContext(actions, false), {
      raw: "",
      clientName: "Maria",
    } as OwnerBotEntities);

    expect(outcome.list?.kind).toBe("CLIENTS");
    expect(outcome.list?.items).toHaveLength(2);
    expect(sendToShopClient).not.toHaveBeenCalled();
  });

  it("resolve o cliente selecionado por id e usa o tipo canônico", async () => {
    const getClient = vi.fn(async () => client({ id: "client-50" }));
    const listClients = vi.fn(async () => []);
    const sendToShopClient = vi.fn(async () => ({ ok: true }));
    const actions = { getClient, listClients, sendToShopClient };
    const command = marketingCommands.find((item) => item.id === "rep.request")!;

    await command.run(makeContext(actions), {
      raw: "",
      clientId: "client-50",
      clientName: "Maria",
    } as OwnerBotEntities);

    expect(getClient).toHaveBeenCalledWith("client-50", ACTOR);
    expect(listClients).not.toHaveBeenCalled();
    expect(sendToShopClient).toHaveBeenCalledWith(
      SHOP,
      "5511999999999",
      expect.any(String),
      expect.objectContaining({
        clientId: "client-50",
        idempotencyKey: OPERATION_ID,
        type: "REVIEW_REQUESTED",
      })
    );
  });

  it("mantém a ambiguidade mesmo quando só um homônimo tem WhatsApp", async () => {
    const sendToShopClient = vi.fn();
    const actions = {
      listClients: vi.fn(async () => [
        client({ id: "client-1", whatsapp: "5511999999999" }),
        client({ id: "client-2", whatsapp: null }),
      ]),
      sendToShopClient,
    };
    const command = marketingCommands.find((item) => item.id === "rep.request")!;

    const outcome = await command.run(makeContext(actions, false), {
      raw: "",
      clientName: "Maria",
    } as OwnerBotEntities);

    expect(outcome.list?.kind).toBe("CLIENTS");
    expect(outcome.list?.items.map((item) => item.id)).toEqual(["client-1", "client-2"]);
    expect(sendToShopClient).not.toHaveBeenCalled();
  });

  it("trata falha de envio como transitória, sem conclude com sucesso", async () => {
    const actions = {
      getClient: vi.fn(async () => client()),
      listClients: vi.fn(async () => []),
      sendToShopClient: vi.fn(async () => ({ ok: false })),
    };
    const command = marketingCommands.find((item) => item.id === "rep.request")!;

    await expect(
      command.run(makeContext(actions), { raw: "", clientId: "client-1" } as OwnerBotEntities)
    ).rejects.toMatchObject({ statusCode: 503 });
  });
  it("informa que a campanha foi agendada, sem afirmar entrega do provedor", async () => {
    const actions = {
      insights: vi.fn(async () => ({
        inactiveCustomers: [
          {
            customerName: "Maria",
            whatsapp: "5511999999999",
          },
        ],
      })),
      sendCampaignToClients: vi.fn(async () => ({ sent: 1, failed: 0, skipped: 0 })),
    };
    const command = marketingCommands.find((item) => item.id === "campaign.inactive")!;

    const outcome = await command.run(makeContext(actions), { raw: "" } as OwnerBotEntities);

    expect(outcome.text).toContain("Campanha agendada para envio");
    expect(outcome.text).not.toContain("mensagens enviadas");
  });
});

describe("comandos de operação — aviso do dia", () => {
  it("informa que o aviso foi agendado, sem afirmar entrega do provedor", async () => {
    const actions = {
      listAppointments: vi.fn(async () => [
        {
          id: "appt-1",
          customerName: "Maria",
          time: "10:00",
          status: "CONFIRMED",
          whatsapp: "5511999999999",
        },
      ]),
      sendCampaignToClients: vi.fn(async () => ({ sent: 1, failed: 0, skipped: 0 })),
    };
    const command = operationCommands.find((item) => item.id === "op.notify.today")!;

    const outcome = await command.run(makeContext(actions), { raw: "" } as OwnerBotEntities);

    expect(outcome.text).toContain("Aviso agendado para envio");
    expect(outcome.text).not.toContain("Aviso enviado");
  });
});

describe("comandos de agenda — lembrete e lista de espera", () => {
  it("envia o lembrete com operationId e falha permite retry", async () => {
    const sendToShopClient = vi.fn(async () => ({ ok: false }));
    const actions = {
      listAppointments: vi.fn(async () => [
        {
          id: "appt-1",
          customerName: "Maria",
          serviceName: "Corte",
          time: "10:00",
          status: "CONFIRMED",
          whatsapp: "5511999999999",
        },
      ]),
      sendToShopClient,
    };
    const command = agendaCommands.find((item) => item.id === "client.reminder")!;

    await expect(
      command.run(makeContext(actions), { raw: "", appointmentId: "appt-1" } as OwnerBotEntities)
    ).rejects.toThrow("WhatsApp indisponível");
    expect(sendToShopClient).toHaveBeenCalledWith(
      SHOP,
      "5511999999999",
      expect.any(String),
      expect.objectContaining({
        idempotencyKey: OPERATION_ID,
        type: "APPOINTMENT_REMINDER",
      })
    );
  });

  it("oferece a lista de espera com profissional ativo do mesmo salão", async () => {
    const offerWaitlistSlot = vi.fn(async () => ({}));
    const actions = {
      listWaitlist: vi.fn(async () => [
        {
          id: "wait-1",
          customerName: "Maria",
          whatsapp: "5511999999999",
          serviceId: "service-1",
          serviceName: "Corte",
          preferredStaffId: "staff-2",
          dateFrom: new Date("2026-10-27T00:00:00.000Z"),
          dateTo: new Date("2026-10-31T00:00:00.000Z"),
          status: "WAITING",
          createdAt: new Date("2026-10-27T00:00:00.000Z"),
        },
      ]),
      listStaff: vi.fn(async () => [
        { id: "staff-1", name: "Ana" },
        { id: "staff-2", name: "Bruno" },
      ]),
      offerWaitlistSlot,
    };
    const command = agendaCommands.find((item) => item.id === "waitlist.offer")!;

    await command.run(makeContext(actions), {
      raw: "",
      waitlistId: "wait-1",
      date: "2026-10-28",
      time: "10:00",
    } as OwnerBotEntities);

    expect(offerWaitlistSlot).toHaveBeenCalledWith(SHOP, "wait-1", {
      date: "2026-10-28",
      time: "10:00",
      staffId: "staff-2",
    });
  });

  it("pede a escolha quando há mais de um profissional e nenhum preferido", async () => {
    const offerWaitlistSlot = vi.fn();
    const actions = {
      listWaitlist: vi.fn(async () => [
        {
          id: "wait-1",
          customerName: "Maria",
          whatsapp: "5511999999999",
          serviceId: "service-1",
          serviceName: "Corte",
          preferredStaffId: null,
          dateFrom: new Date("2026-10-27T00:00:00.000Z"),
          dateTo: new Date("2026-10-31T00:00:00.000Z"),
          status: "WAITING",
          createdAt: new Date("2026-10-27T00:00:00.000Z"),
        },
      ]),
      listStaff: vi.fn(async () => [
        { id: "staff-1", name: "Ana" },
        { id: "staff-2", name: "Bruno" },
      ]),
      offerWaitlistSlot,
    };
    const command = agendaCommands.find((item) => item.id === "waitlist.offer")!;

    const outcome = await command.run(makeContext(actions), {
      raw: "",
      waitlistId: "wait-1",
      date: "2026-10-28",
      time: "10:00",
    } as OwnerBotEntities);

    expect(outcome.list?.kind).toBe("STAFF");
    expect(outcome.list?.items.map((item) => item.id)).toEqual(["staff-1", "staff-2"]);
    expect(outcome.flow?.entities).toEqual({
      waitlistId: "wait-1",
      date: "2026-10-28",
      time: "10:00",
    });
    expect(offerWaitlistSlot).not.toHaveBeenCalled();
  });

  it("não oferece vaga quando não há profissional ativo", async () => {
    const offerWaitlistSlot = vi.fn();
    const actions = {
      listWaitlist: vi.fn(async () => [
        {
          id: "wait-1",
          customerName: "Maria",
          whatsapp: "5511999999999",
          serviceName: "Corte",
          dateFrom: new Date("2026-10-27T00:00:00.000Z"),
          dateTo: new Date("2026-10-31T00:00:00.000Z"),
          status: "WAITING",
          createdAt: new Date("2026-10-27T00:00:00.000Z"),
        },
      ]),
      listStaff: vi.fn(async () => []),
      offerWaitlistSlot,
    };
    const command = agendaCommands.find((item) => item.id === "waitlist.offer")!;

    const outcome = await command.run(makeContext(actions), {
      raw: "",
      waitlistId: "wait-1",
      date: "2026-10-28",
      time: "10:00",
    } as OwnerBotEntities);

    expect(outcome.text).toContain("Não há profissionais ativos");
    expect(offerWaitlistSlot).not.toHaveBeenCalled();
  });
});
