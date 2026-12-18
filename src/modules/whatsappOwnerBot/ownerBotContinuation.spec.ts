import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerBotService } from "./ownerBotService";
import { InMemoryOwnerBotStore } from "./ownerBotStore";
import { OWNER_BOT_COMMANDS } from "./commands/registry";
import { isBareCancelRequest, matchAmbiguousAction } from "./ownerBotService";
import { ACCESS_ALLOWED } from "@/shared/services/accessPolicy";
import { AppError } from "@/shared/errors/AppError";
import { OwnerBotCommandExecutionError, type OwnerBotCommand } from "./commands/types";
import type { OwnerBotActions } from "./ownerBotActions";
import type { OwnerBotMessenger } from "./ownerBotMessenger";

const OWNER_PHONE = "551199999999";

function makeLink() {
  return {
    id: "link-1",
    userId: "user-1",
    barbershopId: "shop-1",
    normalizedPhone: OWNER_PHONE,
    linkedAt: new Date("2026-10-01T00:00:00Z"),
    user: { id: "user-1", name: "Dona Marina", role: "OWNER", active: true },
    barbershop: {
      id: "shop-1",
      name: "Studio Marina",
      businessSegment: "HAIR_SALON",
      whatsapp: OWNER_PHONE,
      active: true,
    },
  };
}

function makeRepo() {
  return {
    findActiveLinksByPhone: vi.fn(async () => [makeLink()]),
    logAction: vi.fn(async (_entry: Record<string, unknown>) => "log-1"),
    touchLink: vi.fn(async () => undefined),
    getPreferences: vi.fn(async () => null),
  };
}

function makeActions(): OwnerBotActions {
  return {
    createExpense: vi.fn(async () => ({ id: "expense-1", title: "produto", amount: 80 })),
    listAppointments: vi.fn(async () => []),
    insights: vi.fn(async () => ({
      period: "30d",
      kpis: {},
      inactiveCustomers: [],
      highlights: [],
    })),
  } as unknown as OwnerBotActions;
}

function buildService(overrides?: {
  actions?: OwnerBotActions;
  repo?: ReturnType<typeof makeRepo>;
  store?: InMemoryOwnerBotStore;
}) {
  const sent: string[] = [];
  const messenger: OwnerBotMessenger = {
    send: vi.fn(async (_phone: string, text: string) => {
      sent.push(text);
      return true;
    }),
  };
  const repo = overrides?.repo ?? makeRepo();
  const actions = overrides?.actions ?? makeActions();
  const store = overrides?.store ?? new InMemoryOwnerBotStore();
  const service = new OwnerBotService({
    repo: repo as never,
    store,
    messenger,
    actions,
    hasAccess: async () => true,
    access: {
      cpf: async () => ACCESS_ALLOWED,
      dashboard: async () => ACCESS_ALLOWED,
      products: async () => ACCESS_ALLOWED,
    },
    now: () => new Date("2026-10-27T12:00:00Z"),
    isPaused: async () => false,
  });
  return { service, sent, actions, repo, store };
}

/** Comando falso registrado no registry durante o teste. */
function pushCommand(command: OwnerBotCommand) {
  OWNER_BOT_COMMANDS.push(command);
}

function removeFakeCommands() {
  for (let i = OWNER_BOT_COMMANDS.length - 1; i >= 0; i -= 1) {
    if (OWNER_BOT_COMMANDS[i].id.startsWith("test.")) OWNER_BOT_COMMANDS.splice(i, 1);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  removeFakeCommands();
});

describe("operationId estável da operação lógica", () => {
  it("sobrevive à etapa de valor e só executa uma vez", async () => {
    const { service, sent, actions, store } = buildService();

    // Sem valor: pede o etapa AMOUNT com operationId nascente.
    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "gastei" });
    const first = (await store.getState(OWNER_PHONE))?.flow?.operationId;
    expect(first).toBeTruthy();

    // Valor informado: a confirmação REUSA o mesmo operationId.
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "80" });
    const second = (await store.getState(OWNER_PHONE))?.flow?.operationId;
    expect(second).toBe(first);
    expect(sent.join(" ")).toContain("Confirma?");

    // Confirmação executa; confirmação repetida não executa de novo.
    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "1" });
    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "1" });

    expect(actions.createExpense).toHaveBeenCalledTimes(1);
    expect(sent.filter((text) => text.includes("✅ Despesa lançada"))).toHaveLength(1);
  });

  it("'não' cancela a confirmação sem executar", async () => {
    const { service, actions } = buildService();

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "gastei 80" });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "não" });

    expect(actions.createExpense).not.toHaveBeenCalled();
  });
});

describe("retry seguro após falha transitória", () => {
  it("libera a reserva do comando e permite uma nova confirmação", async () => {
    let confirmedAttempts = 0;
    pushCommand({
      id: "test.retry.command",
      category: "OPERACAO",
      risk: "WRITE",
      triggers: [/^executar com retry$/],
      keywords: ["executar", "retry"],
      description: "Executar com retry",
      examples: ["executar com retry"],
      async run(ctx) {
        if (!ctx.confirmed) {
          return {
            text: "Executar?\n\nConfirma? Responda 1-Sim ou 2-Não.",
            confirmation: { summary: "Executar ação de retry" },
          };
        }
        confirmedAttempts += 1;
        if (confirmedAttempts === 1) throw new Error("falha transitória simulada");
        return { text: "Ação executada." };
      },
    } as OwnerBotCommand);

    const { service, sent, store } = buildService();

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "executar com retry",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });

    expect(sent.join(" ")).toContain("Não consegui concluir agora");
    expect((await store.getState(OWNER_PHONE))?.flow?.operationId).toBeTruthy();

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "1" });

    expect(confirmedAttempts).toBe(2);
    expect(sent.join(" ")).toContain("✅ Ação executada.");
    expect((await store.getState(OWNER_PHONE))?.flow).toBeUndefined();
  });

  it("libera a reserva do fluxo legado e não duplica após o sucesso", async () => {
    const cancelAppointment = vi
      .fn()
      .mockRejectedValueOnce(new Error("falha transitória no cancelamento"))
      .mockResolvedValueOnce(undefined);
    const actions = {
      ...makeActions(),
      listAppointments: vi.fn(async () => [
        {
          id: "appt-1",
          barbershopId: "shop-1",
          serviceId: "service-1",
          staffId: null,
          customerName: "Maria",
          whatsapp: "5511888888888",
          date: new Date("2026-10-27T00:00:00Z"),
          time: "10:30",
          status: "CONFIRMED" as const,
          serviceName: "Corte",
          servicePrice: 80,
          staffName: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
      cancelAppointment,
    } as unknown as OwnerBotActions;
    const { service, sent, store } = buildService({ actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "cancelar o horário da Maria",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "1" });

    expect(cancelAppointment).toHaveBeenCalledTimes(1);
    expect(sent.join(" ")).toContain("Não consegui concluir agora");
    expect((await store.getState(OWNER_PHONE))?.flow?.operationId).toBeTruthy();

    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "1" });

    expect(cancelAppointment).toHaveBeenCalledTimes(2);
    expect((await store.getState(OWNER_PHONE))?.flow).toBeUndefined();
  });
});

describe("fluxos legados com lista e confirmação", () => {
  it("remover da espera exige escolher o alvo e confirmar em outro passo", async () => {
    const removeWaitlistEntry = vi.fn(async () => undefined);
    const actions = {
      ...makeActions(),
      listWaitlist: vi.fn(async () => [
        {
          id: "wait-1",
          customerName: "Maria",
          whatsapp: "5511888888888",
          serviceName: "Corte",
          dateFrom: null,
          dateTo: null,
          status: "WAITING",
          createdAt: new Date(),
        },
      ]),
      removeWaitlistEntry,
    } as unknown as OwnerBotActions;
    const { service, sent, store } = buildService({ actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "remover da lista de espera",
    });
    expect(sent.join(" ")).toContain("Quem saiu da lista de espera?");

    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    expect(removeWaitlistEntry).not.toHaveBeenCalled();
    expect(sent.join(" ")).toContain("Remover da lista de espera");
    expect((await store.getState(OWNER_PHONE))?.flow?.operationId).toBeTruthy();

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "1" });

    expect(removeWaitlistEntry).toHaveBeenCalledTimes(1);
    expect(removeWaitlistEntry).toHaveBeenCalledWith("shop-1", "wait-1");
  });

  it("enviar lembrete exige escolher o alvo e confirmar em outro passo", async () => {
    const sendToShopClient = vi.fn(async () => ({ ok: true }));
    const actions = {
      ...makeActions(),
      listAppointments: vi.fn(async () => [
        {
          id: "appt-1",
          barbershopId: "shop-1",
          serviceId: "service-1",
          staffId: null,
          customerName: "Maria",
          whatsapp: "5511888888888",
          date: new Date("2026-10-27T00:00:00Z"),
          time: "10:30",
          status: "CONFIRMED" as const,
          serviceName: "Corte",
          servicePrice: 80,
          staffName: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
      sendToShopClient,
    } as unknown as OwnerBotActions;
    const { service, sent } = buildService({ actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "reenviar lembrete do horário de hoje",
    });
    expect(sent.join(" ")).toContain("Para quem é o lembrete?");

    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    expect(sendToShopClient).not.toHaveBeenCalled();
    expect(sent.join(" ")).toContain("Enviar lembrete");

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "1" });

    expect(sendToShopClient).toHaveBeenCalledTimes(1);
    expect(sendToShopClient).toHaveBeenCalledWith(
      "shop-1",
      "5511888888888",
      expect.stringContaining("10:30"),
      expect.objectContaining({
        type: "APPOINTMENT_REMINDER",
        idempotencyKey: expect.stringContaining("ownerbot:reminder:"),
      })
    );
  });

  it("oferecer vaga preserva o alvo escolhido antes de pedir data e hora", async () => {
    const offerWaitlistSlot = vi.fn(async () => undefined);
    const actions = {
      ...makeActions(),
      listWaitlist: vi.fn(async () => [
        {
          id: "wait-2",
          customerName: "Pedro",
          whatsapp: "5511777777777",
          serviceName: "Corte",
          dateFrom: null,
          dateTo: null,
          status: "WAITING",
          createdAt: new Date(),
        },
      ]),
      offerWaitlistSlot,
    } as unknown as OwnerBotActions;
    const { service, sent } = buildService({ actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "oferecer vaga da lista de espera",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    expect(offerWaitlistSlot).not.toHaveBeenCalled();
    expect(sent.join(" ")).toContain("Para que dia?");

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "amanha" });
    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "10:00" });
    expect(sent.join(" ")).toContain("Oferecer vaga");

    await service.handleIncoming({ messageId: "m5", phone: OWNER_PHONE, text: "1" });

    expect(offerWaitlistSlot).toHaveBeenCalledTimes(1);
    expect(offerWaitlistSlot).toHaveBeenCalledWith(
      "shop-1",
      "wait-2",
      expect.objectContaining({ date: "2026-10-28", time: "10:00" })
    );
  });
});

describe("campo genérico (etapa FIELD)", () => {
  it("pede o campo, valida o limite do schema e reexecuta o comando", async () => {
    pushCommand({
      id: "test.field.note",
      category: "OPERACAO",
      risk: "WRITE",
      triggers: [/^anotar observacao$/],
      keywords: ["anotar", "observacao"],
      description: "Anotar observação",
      examples: ["anotar observacao"],
      async run(ctx, entities) {
        if (!entities.note) {
          return {
            text: "",
            flow: {
              kind: "COMMAND",
              step: "FIELD",
              field: { key: "note", prompt: "Qual observação?", input: "TEXT", maxLength: 10 },
            },
          };
        }
        if (!ctx.confirmed) {
          return {
            text: `Observação: ${entities.note}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
            confirmation: { summary: `Salvar observação: ${entities.note}` },
          };
        }
        return { text: "Observação salva." };
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "anotar observacao",
    });
    expect(sent.join(" ")).toContain("Qual observação?");

    // Resposta acima do maxLength do schema: repete o prompt.
    await service.handleIncoming({
      messageId: "m2",
      phone: OWNER_PHONE,
      text: "isso ficou muito grande",
    });
    expect(sent.join(" ")).toContain("até 10 caracteres");

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "ótimo" });
    expect(sent.join(" ")).toContain("Confirma?");

    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "1" });
    expect(sent.join(" ")).toContain("✅ Observação salva.");
  });

  it("campo LIST escolhe o item da lista e segue para a confirmação", async () => {
    pushCommand({
      id: "test.field.list",
      category: "OPERACAO",
      risk: "WRITE",
      triggers: [/^escolher alvo por lista$/],
      keywords: ["escolher", "alvo", "lista"],
      description: "Escolher alvo por lista",
      examples: ["escolher alvo por lista"],
      async run(ctx, entities) {
        if (!entities.targetId) {
          return {
            text: "",
            flow: {
              kind: "COMMAND",
              step: "FIELD",
              field: { key: "targetId", prompt: "Qual alvo?", input: "LIST" },
            },
            list: {
              kind: "CLIENTS",
              items: [{ id: "client-7", label: "Maria" }],
            },
          };
        }
        if (!ctx.confirmed) {
          const summary = `Usar alvo ${entities.targetId}`;
          return {
            text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
            confirmation: { summary },
          };
        }
        return { text: "Alvo escolhido." };
      },
    } as OwnerBotCommand);

    const { service, sent, store } = buildService();
    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "escolher alvo por lista",
    });
    expect(sent.join(" ")).toContain("Qual alvo?");

    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    expect(sent.join(" ")).toContain("Usar alvo client-7");
    expect((await store.getState(OWNER_PHONE))?.flow?.operationId).toBeTruthy();

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "1" });
    expect(sent.join(" ")).toContain("✅ Alvo escolhido.");
  });

  it("campo com resumo pronto confirma sem reexecutar o comando", async () => {
    pushCommand({
      id: "test.field.ready",
      category: "OPERACAO",
      risk: "WRITE",
      triggers: [/^preencher codigo$/],
      keywords: ["preencher", "codigo"],
      description: "Preencher código",
      examples: ["preencher codigo"],
      async run(ctx, entities) {
        if (!entities.note) {
          return {
            text: "",
            flow: {
              kind: "COMMAND",
              step: "FIELD",
              field: { key: "note", prompt: "Qual o código?", input: "TEXT", maxLength: 8 },
              confirmationSummary: "Salvar o código informado",
            },
            confirmation: { summary: "Salvar o código informado" },
          };
        }
        if (!ctx.confirmed) {
          return { text: "Salvo?", confirmation: { summary: "Salvar o código informado" } };
        }
        return { text: "Código salvo." };
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "preencher codigo" });
    expect(sent.join(" ")).toContain("Qual o código?");

    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "azul" });
    // Resumo já pronto: pede confirmação direto (sem passar pelo comando).
    expect(sent.join(" ")).toContain("Salvar o código informado");
    expect(sent.join(" ")).toContain("Confirma");

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "1" });
    expect(sent.join(" ")).toContain("Código salvo.");
  });
});

describe("listas com continuação (resume)", () => {
  it("ambiguidade: 'comprei' pergunta despesa ou pedido de compra", async () => {
    const { service, sent, actions } = buildService();

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "comprei 80 de produto",
    });
    expect(sent.join(" ")).toContain("Você quis dizer");
    expect(sent.join(" ")).toContain("Despesa");
    expect(sent.join(" ")).toContain("Pedido de compra");

    // Opção 2 ainda não existe (pedido de compra entra na Fase 4).
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "2" });
    expect(sent.join(" ")).toContain("ainda não está disponível");
    expect(actions.createExpense).not.toHaveBeenCalled();

    // Opção 1 vira despesa com o valor já extraído, na confirmação.
    await service.handleIncoming({
      messageId: "m3",
      phone: OWNER_PHONE,
      text: "comprei 80 de produto",
    });
    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "1" });
    expect(sent.join(" ")).toContain("Confirma?");
    await service.handleIncoming({ messageId: "m5", phone: OWNER_PHONE, text: "1" });

    expect(actions.createExpense).toHaveBeenCalledTimes(1);
    expect(actions.createExpense).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 80 }),
      expect.anything()
    );
  });

  it("resume ENTITY: escolhe o item da lista e reexecuta com a entidade", async () => {
    pushCommand({
      id: "test.pick.client",
      category: "CLIENTES",
      risk: "READ",
      triggers: [/^escolher cliente teste$/],
      keywords: ["escolher", "cliente"],
      description: "Escolher cliente (teste)",
      examples: ["escolher cliente teste"],
      async run(_ctx, entities) {
        if (!entities.clientId) {
          return {
            text: "Qual cliente?",
            list: {
              kind: "CLIENTS",
              items: [{ id: "client-9", label: "Maria" }],
              resume: { mode: "ENTITY", commandId: "test.pick.client", entityKey: "clientId" },
            },
          };
        }
        return { text: `Cliente escolhido: ${entities.clientId}` };
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "escolher cliente teste",
    });
    expect(sent.join(" ")).toContain("Qual cliente?");

    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    expect(sent.join(" ")).toContain("Cliente escolhido: client-9");
  });
});

describe("erros seguros", () => {
  it("falha interna vira mensagem genérica (sem detalhe de infra)", async () => {
    pushCommand({
      id: "test.boom.internal",
      category: "OPERACAO",
      risk: "READ",
      triggers: [/^explodir interno$/],
      keywords: ["explodir"],
      description: "Explodir (teste)",
      examples: ["explodir interno"],
      async run() {
        throw new Error('Invalid `prisma.barbershop.findUnique()` column "foo" does not exist');
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();
    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "explodir interno" });

    const reply = sent.join(" ");
    expect(reply).toContain("Não consegui concluir agora");
    expect(reply).not.toContain("prisma");
    expect(reply).not.toContain("column");
  });

  it("AppError técnico sem código seguro vira mensagem genérica", async () => {
    pushCommand({
      id: "test.boom.app-error",
      category: "OPERACAO",
      risk: "READ",
      triggers: [/^explodir app error$/],
      keywords: ["explodir"],
      description: "Explodir AppError (teste)",
      examples: ["explodir app error"],
      async run() {
        throw new AppError(
          "connection failed: postgres://user:secret@internal-host/database",
          500
        );
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();
    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "explodir app error",
    });

    const reply = sent.join(" ");
    expect(reply).toContain("Não consegui concluir agora");
    expect(reply).not.toContain("postgres");
    expect(reply).not.toContain("secret");
  });

  it("AppError com payload JSON vira a mensagem amigável", async () => {
    pushCommand({
      id: "test.boom.business",
      category: "OPERACAO",
      risk: "READ",
      triggers: [/^explodir negocio$/],
      keywords: ["explodir"],
      description: "Explodir negócio (teste)",
      examples: ["explodir negocio"],
      async run() {
        throw new AppError(
          JSON.stringify({ code: "OUT_OF_STOCK", message: "Estoque insuficiente deste item" }),
          400
        );
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();
    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "explodir negocio" });

    const reply = sent.join(" ");
    expect(reply).toContain("Estoque insuficiente deste item");
    expect(reply).not.toContain("{");
  });
});

describe("privacidade na saída", () => {
  it("mascara CPF na resposta e no payload de auditoria", async () => {
    pushCommand({
      id: "test.show.cpf",
      category: "CLIENTES",
      risk: "READ",
      triggers: [/mostrar cpf teste/],
      keywords: ["mostrar", "cpf"],
      description: "Mostrar CPF (teste)",
      examples: ["mostrar cpf teste"],
      async run() {
        return { text: "CPF do cliente: 123.456.789-01" };
      },
    } as OwnerBotCommand);

    const { service, sent, repo } = buildService();
    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "mostrar cpf teste 123.456.789-01",
    });

    const reply = sent.join(" ");
    expect(reply).not.toContain("123.456.789-01");
    expect(reply).toContain("***.***.***-**");

    const logged = vi.mocked(repo.logAction).mock.calls.map((call) => call[0]);
    const requestRaw = JSON.stringify(logged);
    expect(requestRaw).not.toContain("123.456.789-01");
  });

  it("não persiste texto livre com PII no estado da conversa", async () => {
    pushCommand({
      id: "test.show.list-pii",
      category: "CLIENTES",
      risk: "READ",
      triggers: [/mostrar lista com pii teste/],
      keywords: ["mostrar", "lista", "pii"],
      description: "Mostrar lista com PII (teste)",
      examples: ["mostrar lista com pii teste"],
      async run() {
        return {
          text: "Lista",
          list: {
            kind: "CLIENTS",
            items: [{ id: "client-1", label: "Contato 11 99999 8888" }],
          },
        };
      },
    } as OwnerBotCommand);

    const { service, store } = buildService();
    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "mostrar lista com pii teste",
    });

    const state = await store.getState(OWNER_PHONE);
    expect(state?.lastList?.items[0]?.label).toBe("Contato ***8888");
    expect(JSON.stringify(state)).not.toContain("99999 8888");
  });
});

describe("teto de campanha em massa", () => {
  it("consome a cota só na execução confirmada e bloqueia o segundo disparo", async () => {
    pushCommand({
      id: "test.broadcast",
      category: "MARKETING",
      risk: "SENSITIVE",
      broadcast: true,
      triggers: [/^disparar teste agora$/],
      keywords: ["disparar"],
      description: "Disparar (teste)",
      examples: ["disparar teste agora"],
      async run(ctx) {
        if (!ctx.confirmed) {
          return {
            text: "Disparar mensagem para todos?\n\nPara confirmar, digite CONFIRMAR.",
            confirmation: { summary: "Disparar mensagem em massa" },
          };
        }
        return { text: "Disparado." };
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "disparar teste agora",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "CONFIRMAR" });
    expect(sent.join(" ")).toContain("✅ Disparado.");

    await service.handleIncoming({
      messageId: "m3",
      phone: OWNER_PHONE,
      text: "disparar teste agora",
    });
    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "CONFIRMAR" });

    expect(sent.join(" ")).toContain("disparo em massa hoje");
    expect(sent.filter((text) => text.includes("✅ Disparado."))).toHaveLength(1);
  });

  it("libera a cota quando o disparo falha antes do efeito externo", async () => {
    let attempts = 0;
    pushCommand({
      id: "test.broadcast.retry",
      category: "MARKETING",
      risk: "SENSITIVE",
      broadcast: true,
      triggers: [/^disparar com retry$/],
      keywords: ["disparar", "retry"],
      description: "Disparar com retry",
      examples: ["disparar com retry"],
      async run(ctx) {
        if (!ctx.confirmed) {
          return {
            text: "Disparar? Para confirmar, digite CONFIRMAR.",
            confirmation: { summary: "Disparar com retry" },
          };
        }
        attempts += 1;
        if (attempts === 1) {
          throw new OwnerBotCommandExecutionError(
            "falha transitória antes do disparo",
            false
          );
        }
        return { text: "Disparado.", sideEffectCompleted: true };
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();
    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "disparar com retry",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "CONFIRMAR" });
    expect(sent.join(" ")).toContain("Não consegui concluir agora");

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "CONFIRMAR" });

    expect(attempts).toBe(2);
    expect(sent.join(" ")).toContain("✅ Disparado.");
    expect(sent.join(" ")).not.toContain("disparo em massa hoje");
  });

  it("mantém a cota quando a falha deixa o efeito externo desconhecido", async () => {
    let executions = 0;
    pushCommand({
      id: "test.broadcast.unknown-effect",
      category: "MARKETING",
      risk: "SENSITIVE",
      broadcast: true,
      triggers: [/^disparar com efeito desconhecido$/],
      keywords: ["disparar", "desconhecido"],
      description: "Disparar com efeito desconhecido",
      examples: ["disparar com efeito desconhecido"],
      async run(ctx) {
        if (!ctx.confirmed) {
          return {
            text: "Disparar? Para confirmar, digite CONFIRMAR.",
            confirmation: { summary: "Disparar com efeito desconhecido" },
          };
        }
        executions += 1;
        throw new Error("falha depois de um efeito possível");
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();
    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "disparar com efeito desconhecido",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "CONFIRMAR" });
    expect(executions).toBe(1);

    // Uma nova tentativa não pode reenviar enquanto a cota do dia estiver reservada.
    await service.handleIncoming({
      messageId: "m3",
      phone: OWNER_PHONE,
      text: "disparar com efeito desconhecido",
    });
    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "CONFIRMAR" });

    expect(executions).toBe(1);
    expect(sent.join(" ")).toContain("disparo em massa hoje");
  });

  it("não queima a cota quando o comando informa que não houve envio", async () => {
    pushCommand({
      id: "test.broadcast.empty",
      category: "MARKETING",
      risk: "SENSITIVE",
      broadcast: true,
      triggers: [/^disparar sem destinatarios$/],
      keywords: ["disparar", "destinatarios"],
      description: "Disparar sem destinatários",
      examples: ["disparar sem destinatarios"],
      async run(ctx) {
        if (!ctx.confirmed) {
          return {
            text: "Disparar? Para confirmar, digite CONFIRMAR.",
            confirmation: { summary: "Disparar sem destinatários" },
          };
        }
        return { text: "Nenhum destinatário.", sideEffectCompleted: false };
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();
    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "disparar sem destinatarios",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "CONFIRMAR" });
    await service.handleIncoming({
      messageId: "m3",
      phone: OWNER_PHONE,
      text: "disparar sem destinatarios",
    });
    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "CONFIRMAR" });

    expect(sent.join(" ")).not.toContain("disparo em massa hoje");
    expect(sent.filter((text) => text.includes("Nenhum destinatário"))).toHaveLength(2);
  });

  it("exige CONFIRMAR em maiúsculas", async () => {
    let executions = 0;
    pushCommand({
      id: "test.broadcast.strict",
      category: "MARKETING",
      risk: "SENSITIVE",
      broadcast: true,
      triggers: [/^disparar sensivel$/],
      keywords: ["disparar", "sensivel"],
      description: "Disparar sensível",
      examples: ["disparar sensivel"],
      async run(ctx) {
        if (!ctx.confirmed) {
          return {
            text: "Disparar? Para confirmar, digite CONFIRMAR.",
            confirmation: { summary: "Disparar sensível" },
          };
        }
        executions += 1;
        return { text: "Disparado.", sideEffectCompleted: true };
      },
    } as OwnerBotCommand);

    const { service, sent } = buildService();
    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "disparar sensivel",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "confirmar" });

    expect(executions).toBe(0);
    expect(sent.join(" ")).toContain("digite CONFIRMAR (em maiúsculas)");
  });
});

describe("reconhecimento (funções puras)", () => {
  it("'comprei' é ambíguo; 'gastei' não é", () => {
    expect(matchAmbiguousAction("comprei 80 de produto")).toEqual([
      "fin.expense.create",
      "purchase.order.create",
    ]);
    expect(matchAmbiguousAction("gastei 80 de produto")).toBeNull();
  });

  it("'cancelar' só (sem objeto) é alvo de cancelamento", () => {
    expect(isBareCancelRequest("cancelar")).toBe(true);
    expect(isBareCancelRequest("Cancelar!")).toBe(true);
    expect(isBareCancelRequest("cancelar o horário da Maria")).toBe(false);
    expect(isBareCancelRequest("remover horario")).toBe(false);
  });
});
