import { beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerBotService } from "./ownerBotService";
import { InMemoryOwnerBotStore } from "./ownerBotStore";
import { ACCESS_ALLOWED } from "@/shared/services/accessPolicy";
import { AppError } from "@/shared/errors/AppError";
import type { OwnerBotActions } from "./ownerBotActions";
import type { OwnerBotMessenger } from "./ownerBotMessenger";
import type { OwnerBotInvoice, OwnerBotInvoiceable } from "./ownerBotInvoiceActions";

const PHONE = "551199999999";

const link = {
  id: "link-1",
  userId: "user-1",
  barbershopId: "shop-1",
  normalizedPhone: PHONE,
  linkedAt: new Date("2026-10-01T00:00:00Z"),
  user: { id: "user-1", name: "Dona Marina", role: "OWNER", active: true },
  barbershop: {
    id: "shop-1",
    name: "Studio Marina",
    businessSegment: "HAIR_SALON",
    whatsapp: PHONE,
    active: true,
  },
};

const invoice = (over: Partial<OwnerBotInvoice> = {}): OwnerBotInvoice => ({
  id: "inv-1",
  number: "101",
  status: "ISSUED",
  customerName: "Maria Silva",
  customerPhone: "5511988887777",
  hasCustomerEmail: false,
  totalCents: 8000,
  issuedAt: new Date("2026-10-26T15:00:00Z"),
  createdAt: new Date("2026-10-26T14:59:00Z"),
  rejectionReason: null,
  pendingNotice: null,
  cancelPending: false,
  cancelStage: null,
  appointmentId: "apt-1",
  homologation: false,
  ...over,
});

const apt = (over: Partial<OwnerBotInvoiceable> = {}): OwnerBotInvoiceable => ({
  id: "apt-1",
  customerName: "Maria Silva",
  serviceName: "Corte",
  valueCents: 8000,
  completedAt: new Date("2026-10-26T15:00:00Z"),
  blocked: null,
  invoiced: false,
  ...over,
});

function setup(actionsOver: Record<string, unknown>) {
  const sent: string[] = [];
  const messenger: OwnerBotMessenger = {
    send: vi.fn(async (_p: string, text: string) => {
      sent.push(text);
      return true;
    }),
  };
  const actions = {
    listInvoices: vi.fn(async () => ({
      items: [invoice()],
      summary: { issuedMonthCents: 8000, issuedMonthCount: 1, pendingCount: 0, rejectedCount: 0 },
    })),
    getInvoice: vi.fn(async () => invoice()),
    listInvoiceable: vi.fn(async () => [apt()]),
    getInvoiceable: vi.fn(async () => apt()),
    getFiscalReadiness: vi.fn(async () => ({ ready: true })),
    ...actionsOver,
  } as unknown as OwnerBotActions;
  const service = new OwnerBotService({
    repo: {
      findActiveLinksByPhone: vi.fn(async () => [link]),
      findActiveLinksByUser: vi.fn(async () => []),
      logAction: vi.fn(async () => "log-1"),
      touchLink: vi.fn(async () => undefined),
      getPreferences: vi.fn(async () => null),
    } as never,
    store: new InMemoryOwnerBotStore(),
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
  let n = 0;
  const say = async (text: string) => {
    n += 1;
    await service.handleIncoming({ messageId: `m${n}`, phone: PHONE, text });
    return sent[sent.length - 1] ?? "";
  };
  return { say, sent, actions };
}

beforeEach(() => vi.clearAllMocks());

describe("invoice.cancel: motivo por campo + CONFIRMAR", () => {
  it("aceita motivo com “não”, valida o mínimo de 15 e só cancela após CONFIRMAR", async () => {
    const cancelInvoice = vi.fn(async () => invoice({ status: "CANCELED" }));
    const { say, sent } = setup({ cancelInvoice });

    expect(await say("cancelar a nota da Maria")).toContain("Qual o motivo do cancelamento?");

    // curto: repete a pergunta, nada é cancelado
    expect(await say("erro")).toContain("ficou curto");

    // motivo real com “não” NÃO pode abortar o fluxo
    const confirm = await say("Valor errado, o serviço não foi prestado nesse dia");
    expect(confirm).toContain("Cancelar NFS-e");
    expect(confirm).toContain("CONFIRMAR");
    expect(cancelInvoice).not.toHaveBeenCalled();

    // “1”/“sim” não bastam para ato sensível
    await say("sim");
    expect(cancelInvoice).not.toHaveBeenCalled();

    const done = await say("CONFIRMAR");
    expect(done).toContain("cancelada");
    expect(cancelInvoice).toHaveBeenCalledTimes(1);
    expect(cancelInvoice).toHaveBeenCalledWith(
      "inv-1",
      "Valor errado, o serviço não foi prestado nesse dia",
      expect.objectContaining({ barbershopId: "shop-1" })
    );
    expect(sent.join("\n")).not.toContain("cancelei");
  });

  it("só a mensagem inteira “não” aborta o campo de motivo", async () => {
    const cancelInvoice = vi.fn();
    const { say } = setup({ cancelInvoice });
    await say("cancelar a nota da Maria");
    const reply = await say("não");
    expect(reply).not.toContain("Qual o motivo");
    expect(cancelInvoice).not.toHaveBeenCalled();
  });

  it("com mais de uma candidata mostra lista numerada e continua pelo número", async () => {
    const cancelInvoice = vi.fn(async () => invoice({ id: "inv-2", status: "CANCELED" }));
    const listInvoices = vi.fn(async () => ({
      items: [invoice(), invoice({ id: "inv-2", number: "102", customerName: "João Souza" })],
      summary: { issuedMonthCents: 0, issuedMonthCount: 0, pendingCount: 0, rejectedCount: 0 },
    }));
    const getInvoice = vi.fn(async (_s: string, id: string) =>
      id === "inv-2"
        ? invoice({ id: "inv-2", number: "102", customerName: "João Souza" })
        : invoice()
    );
    const { say } = setup({ cancelInvoice, listInvoices, getInvoice });

    const list = await say("cancelar a nota");
    expect(list).toContain("1. nº 101");
    expect(list).toContain("2. nº 102");

    expect(await say("2")).toContain("Qual o motivo do cancelamento?");
    await say("Cliente desistiu do serviço antes da execução");
    await say("CONFIRMAR");
    expect(cancelInvoice).toHaveBeenCalledWith("inv-2", expect.any(String), expect.anything());
  });

  it("recusa do use case (4xx) vira texto fixo, sem repassar a mensagem", async () => {
    const cancelInvoice = vi.fn(async () => {
      throw new AppError("Provedor X: token=abc123 inválido", 422);
    });
    const { say, sent } = setup({ cancelInvoice });
    await say("cancelar a nota da Maria");
    await say("Emitida em duplicidade para o mesmo atendimento");
    const out = await say("CONFIRMAR");
    expect(out).toContain("recusou o cancelamento");
    expect(sent.join("\n")).not.toContain("abc123");
  });

  it("nota com cancelamento já em andamento não pede motivo", async () => {
    const listInvoices = vi.fn(async () => ({
      items: [invoice({ cancelPending: true })],
      summary: { issuedMonthCents: 0, issuedMonthCount: 0, pendingCount: 0, rejectedCount: 0 },
    }));
    const { say } = setup({ listInvoices });
    expect(await say("cancelar a nota da Maria")).toContain("Não há notas emitidas");
  });
});

describe("invoice.issue", () => {
  it("pede CONFIRMAR, emite como consumidor final e usa chave de idempotência", async () => {
    const issueInvoice = vi.fn(async () => invoice());
    const { say } = setup({ issueInvoice });

    const ask = await say("emitir nota da Maria");
    expect(ask).toContain("consumidor final");
    expect(ask).toContain("R$");
    expect(ask).toContain("CONFIRMAR");
    expect(issueInvoice).not.toHaveBeenCalled();

    const done = await say("CONFIRMAR");
    expect(done).toContain("emitida");
    expect(issueInvoice).toHaveBeenCalledTimes(1);
    const [appointmentId, , key] = issueInvoice.mock.calls[0] as unknown as [
      string,
      unknown,
      string,
    ];
    expect(appointmentId).toBe("apt-1");
    expect(key).toMatch(/^ownerbot:invoice-issue:/);
  });

  it("combo fica de fora e aponta o painel", async () => {
    const issueInvoice = vi.fn();
    const listInvoiceable = vi.fn(async () => [apt({ blocked: "COMBO" })]);
    const { say } = setup({ issueInvoice, listInvoiceable });
    expect(await say("emitir nota da Maria")).toContain("combo");
    expect(issueInvoice).not.toHaveBeenCalled();
  });

  it("atendimentos já notados não são candidatos; vários candidatos viram lista", async () => {
    const listInvoiceable = vi.fn(async () => [
      apt({ invoiced: true }),
      apt({ id: "apt-2", customerName: "Ana Lima" }),
      apt({ id: "apt-3", customerName: "Bia Costa" }),
    ]);
    const { say } = setup({ listInvoiceable });
    const out = await say("emitir nota fiscal");
    expect(out).toContain("1. Ana Lima");
    expect(out).toContain("2. Bia Costa");
    expect(out).not.toContain("Maria Silva");
  });
});

describe("invoice.issue: configuração fiscal, fiado, pacote e janela de busca", () => {
  it.each([
    ["DISABLED", "desativada"],
    ["MISSING_KEY", "sem a chave"],
    ["CERTIFICATE_EXPIRED", "vencido"],
  ])("configuração fiscal %s: recusa ANTES de pedir CONFIRMAR", async (reason, text) => {
    const issueInvoice = vi.fn();
    const listInvoiceable = vi.fn(async () => [apt()]);
    const { say } = setup({
      issueInvoice,
      listInvoiceable,
      getFiscalReadiness: vi.fn(async () => ({ ready: false, reason })),
    });
    const out = await say("emitir nota da Maria");
    expect(out).toContain(text);
    expect(out).not.toContain("CONFIRMAR");
    expect(listInvoiceable).not.toHaveBeenCalled();
    expect(issueInvoice).not.toHaveBeenCalled();
  });

  it("reemitir também confere a configuração fiscal antes de confirmar", async () => {
    const reissueInvoice = vi.fn();
    const { say } = setup({
      reissueInvoice,
      getFiscalReadiness: vi.fn(async () => ({ ready: false, reason: "DISABLED" })),
    });
    const out = await say("emitir de novo a nota da Maria");
    expect(out).toContain("desativada");
    expect(out).not.toContain("1-Sim");
    expect(reissueInvoice).not.toHaveBeenCalled();
  });

  it("fiado e pacote ficam de fora e apontam o painel", async () => {
    const issueInvoice = vi.fn();
    const fiado = setup({
      issueInvoice,
      listInvoiceable: vi.fn(async () => [apt({ blocked: "FIADO" })]),
    });
    expect(await fiado.say("emitir nota da Maria")).toContain("fiado");

    const pacote = setup({
      issueInvoice,
      listInvoiceable: vi.fn(async () => [apt({ blocked: "PACKAGE" })]),
    });
    expect(await pacote.say("emitir nota da Maria")).toContain("pacote");
    expect(issueInvoice).not.toHaveBeenCalled();
  });

  it("atendimento escolhido que é fiado não chega à confirmação", async () => {
    const getInvoiceable = vi.fn(async () => apt({ blocked: "FIADO" }));
    const issueInvoice = vi.fn();
    const listInvoiceable = vi.fn(async () => [
      apt({ id: "apt-2", customerName: "Ana Lima" }),
      apt({ id: "apt-3", customerName: "Bia Costa" }),
    ]);
    const { say } = setup({ getInvoiceable, issueInvoice, listInvoiceable });
    await say("emitir nota fiscal");
    const out = await say("1");
    expect(out).toContain("fiado");
    expect(out).not.toContain("CONFIRMAR");
    expect(issueInvoice).not.toHaveBeenCalled();
  });

  it("sem nome busca 30 dias; com nome amplia a janela para 12 meses", async () => {
    const recent = vi.fn(async () => [apt()]);
    await setup({ listInvoiceable: recent }).say("emitir nota fiscal");
    expect(recent).toHaveBeenCalledWith("shop-1", 20, 30);

    const wide = vi.fn(async () => [apt()]);
    await setup({ listInvoiceable: wide }).say("emitir nota da Maria");
    expect(wide).toHaveBeenCalledWith("shop-1", 20, 365);
  });

  it("sem resultado no período recente sugere citar o cliente", async () => {
    const { say } = setup({ listInvoiceable: vi.fn(async () => []) });
    const out = await say("emitir nota fiscal");
    expect(out).toContain("30 dias");
    expect(out).toContain("diga o cliente");
  });
});

describe("invoice.reissue / resend / status / list", () => {
  it("“emitir de novo” vai para reissue (WRITE: 1-Sim) e nunca para issue", async () => {
    const reissueInvoice = vi.fn(async () => invoice());
    const issueInvoice = vi.fn();
    const listInvoices = vi.fn(async () => ({
      items: [invoice({ status: "REJECTED", rejectionReason: "E123" })],
      summary: { issuedMonthCents: 0, issuedMonthCount: 0, pendingCount: 0, rejectedCount: 1 },
    }));
    const { say } = setup({ reissueInvoice, issueInvoice, listInvoices });
    const ask = await say("emitir de novo a nota da Maria");
    expect(ask).toContain("Reemitir NFS-e");
    expect(ask).toContain("1-Sim");
    await say("1");
    expect(reissueInvoice).toHaveBeenCalledTimes(1);
    expect(issueInvoice).not.toHaveBeenCalled();
  });

  it("reenvio usa o telefone da nota (mascarado) e confirma com 1-Sim", async () => {
    const resendInvoice = vi.fn(async () => ({ channel: "WHATSAPP" as const, sent: true }));
    const { say } = setup({ resendInvoice });
    const ask = await say("reenviar a nota da Maria");
    expect(ask).toContain("WhatsApp");
    expect(ask).not.toContain("5511988887777");
    await say("1");
    expect(resendInvoice).toHaveBeenCalledWith("inv-1", "WHATSAPP", expect.anything(), undefined);
  });

  it("reenvio por e-mail sem e-mail na nota é recusado antes de confirmar", async () => {
    const resendInvoice = vi.fn();
    const { say } = setup({ resendInvoice });
    expect(await say("reenviar a nota da Maria por email")).toContain("não tem e-mail");
    expect(resendInvoice).not.toHaveBeenCalled();
  });

  it("status mostra situação e valor; lista resume o mês sem expor documento", async () => {
    const { say } = setup({});
    const status = await say("status da nota da Maria");
    expect(status).toContain("emitida");
    expect(status).toContain("R$");
    const list = await say("listar notas fiscais");
    expect(list).toContain("1. nº 101");
    expect(list).toContain("No mês: 1 emitida");
  });
});
