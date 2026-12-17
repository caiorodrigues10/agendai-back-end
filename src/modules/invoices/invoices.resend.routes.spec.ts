/// <reference types="vitest/globals" />
/**
 * Rotas de reenvio de nota fiscal (Fase 2): `POST /invoices/:id/resend/email`
 * e `POST /invoices/:id/resend/whatsapp`.
 *
 * Cobertura (nivel HTTP, com as rotas reais):
 *  - corpo opcional: sem `to` usa o e-mail/telefone do cliente da nota;
 *  - destinatário invalido no corpo → 400 antes de qualquer envio;
 *  - nota que nao esta emitida → 409 com mensagem clara;
 *  - nota de OUTRO salao → 404 (o findFirst sempre leva o barbershopId da sessao);
 *  - limite por nota/canal → 429 amigavel;
 *  - WhatsApp desconectado → 409 sem disparar;
 *  - rota antiga `POST /invoices/:id/resend` foi removida (404).
 *
 * Provedores de envio (Resend/Evolution) sao dubles: nenhum envio real aqui.
 */
import "reflect-metadata";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { AppError } from "@/shared/errors/AppError";
import { invoiceRoutes } from "./invoices.routes";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  appointmentFindMany: vi.fn(),
  sendEmail: vi.fn(),
  requireWhatsAppInstance: vi.fn(),
  sendWhatsApp: vi.fn(),
  fetchPdf: vi.fn(),
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    taxInvoice: { findFirst: mocks.findFirst, updateMany: mocks.updateMany },
    appointment: { findMany: mocks.appointmentFindMany },
    barbershop: { findUnique: vi.fn().mockResolvedValue({ name: "Salão Teste" }) },
  },
}));
vi.mock("./invoiceResendChannels", () => ({
  invoiceResendChannels: {
    sendEmail: mocks.sendEmail,
    requireWhatsAppInstance: mocks.requireWhatsAppInstance,
    sendWhatsApp: mocks.sendWhatsApp,
    fetchPdf: mocks.fetchPdf,
  },
}));
vi.mock("@/shared/infra/http/middlewares/authenticate", () => ({
  authenticate: async (req: { user?: unknown }) => {
    req.user = { id: "owner", role: "OWNER", barbershopId: "shop" };
  },
}));
vi.mock("@/shared/infra/http/middlewares/authorize", () => ({
  authorize: () => async () => {},
}));
vi.mock("@/shared/infra/http/middlewares/checkSubscription", () => ({
  checkSubscription: async () => {},
}));
vi.mock("@/shared/infra/http/middlewares/checkDashboardAccess", () => ({
  checkDashboardAccess: async () => {},
}));
vi.mock("@/shared/infra/http/middlewares/setRlsContext", () => ({
  setRlsContext: async () => {},
}));

const makeInvoice = (over: Record<string, unknown> = {}) => ({
  id: "i1",
  barbershopId: "shop",
  status: "AUTHORIZED",
  externalId: "SIM-0001",
  number: "000001",
  recipientName: "Ana Souza",
  recipientDoc: "11122233344",
  recipientEmail: "ana@exemplo.com",
  description: "Corte",
  serviceValue: 50,
  issValue: 2.5,
  protocol: null,
  pdfUrl: null,
  appointmentId: null,
  issuedAt: new Date("2026-12-10T12:00:00Z"),
  xmlContent: null,
  ...over,
});

const post = (url: string, payload?: Record<string, unknown>) =>
  app.inject(payload === undefined ? { method: "POST", url } : { method: "POST", url, payload });

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  // Mesmo contrato do handler global: ZodError → 400; AppError → statusCode.
  app.setErrorHandler((err: unknown, _req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ success: false, message: "Dados inválidos" });
    }
    const statusCode =
      err instanceof AppError
        ? err.statusCode
        : ((err as { statusCode?: number } | null)?.statusCode ?? 500);
    const message = err instanceof Error ? err.message : "Erro inesperado.";
    return reply.code(statusCode).send({ success: false, message });
  });
  await app.register(invoiceRoutes, { prefix: "/api" });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  mocks.findFirst.mockClear();
  mocks.updateMany.mockClear();
  mocks.appointmentFindMany.mockClear();
  mocks.sendEmail.mockClear();
  mocks.requireWhatsAppInstance.mockClear();
  mocks.sendWhatsApp.mockClear();
  mocks.findFirst.mockResolvedValue(makeInvoice());
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.appointmentFindMany.mockResolvedValue([]);
  mocks.sendEmail.mockResolvedValue({ ok: true });
  mocks.requireWhatsAppInstance.mockResolvedValue("shop-1");
  mocks.sendWhatsApp.mockResolvedValue({ ok: true });
  mocks.fetchPdf.mockReset();
});

describe("POST /api/invoices/:id/resend/email", () => {
  it("sem corpo usa o e-mail do cliente, anexa o PDF e responde { channel, to }", async () => {
    const res = await post("/api/invoices/i1/resend/email");

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      success: true,
      data: { channel: "EMAIL", to: "ana@exemplo.com" },
    });
    // Isolamento por salão: a busca sempre leva o barbershopId da sessão.
    expect(mocks.findFirst).toHaveBeenCalledWith({ where: { id: "i1", barbershopId: "shop" } });
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "ana@exemplo.com",
        attachments: [expect.objectContaining({ filename: "nfse-000001.pdf" })],
      })
    );
  });

  it("aceita destinatário alternativo no corpo e normaliza o e-mail", async () => {
    const ok = await post("/api/invoices/i1/resend/email", { to: " Novo@Exemplo.com " });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.to).toBe("novo@exemplo.com");

    const bad = await post("/api/invoices/i1/resend/email", { to: "invalido" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().success).toBe(false);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
  });

  it("recusa nota que não está emitida com 409 e mensagem clara", async () => {
    mocks.findFirst.mockResolvedValue(makeInvoice({ status: "PROCESSING" }));

    const res = await post("/api/invoices/i1/resend/email");

    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/Só notas emitidas/);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("nota de outro salão responde 404 e não envia nada", async () => {
    mocks.findFirst.mockResolvedValue(null);

    const res = await post("/api/invoices/i1/resend/email");

    expect(res.statusCode).toBe(404);
    expect(mocks.findFirst).toHaveBeenCalledWith({ where: { id: "i1", barbershopId: "shop" } });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("limite por nota e canal responde 429 amigável sem disparar", async () => {
    // reserveResend: 1º updateMany reseta a janela, 2º consome a vaga (count 0 = limite).
    mocks.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    const res = await post("/api/invoices/i1/resend/email");

    expect(res.statusCode).toBe(429);
    expect(res.json().message).toMatch(/Limite de reenvios atingido/);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});

describe("POST /api/invoices/:id/resend/whatsapp", () => {
  it("sem corpo usa o telefone do agendamento e envia o PDF como documento", async () => {
    mocks.findFirst.mockResolvedValue(makeInvoice({ appointmentId: "a1" }));
    mocks.appointmentFindMany.mockResolvedValue([{ id: "a1", whatsapp: "(11) 99999-8888" }]);

    const res = await post("/api/invoices/i1/resend/whatsapp");

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ channel: "WHATSAPP", to: "5511999998888" });
    expect(mocks.appointmentFindMany).toHaveBeenCalledWith({
      where: { barbershopId: "shop", id: { in: ["a1"] } },
      select: { id: true, whatsapp: true },
    });
    expect(mocks.requireWhatsAppInstance).toHaveBeenCalledWith("shop");
    expect(mocks.sendWhatsApp).toHaveBeenCalledWith(
      expect.objectContaining({ instanceName: "shop-1", phone: "5511999998888" })
    );
  });

  it("valida o telefone do corpo (400) antes de qualquer chamada de envio", async () => {
    const res = await post("/api/invoices/i1/resend/whatsapp", { to: "123" });

    expect(res.statusCode).toBe(400);
    expect(res.json().success).toBe(false);
    expect(mocks.requireWhatsAppInstance).not.toHaveBeenCalled();
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
  });

  it("sem telefone na nota e sem corpo pede o número (400)", async () => {
    const res = await post("/api/invoices/i1/resend/whatsapp");

    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/Informe o telefone/);
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
  });

  it("WhatsApp do salão desconectado responde 409 e não consome o limite", async () => {
    mocks.requireWhatsAppInstance.mockRejectedValue(
      new AppError("Conecte o WhatsApp do salão em Configurações para enviar mensagens.", 409)
    );

    const res = await post("/api/invoices/i1/resend/whatsapp", { to: "(11) 98888-7777" });

    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/WhatsApp/);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
  });
});

describe("rota antiga removida", () => {
  it("POST /invoices/:id/resend não existe mais (404)", async () => {
    const res = await post("/api/invoices/i1/resend", { channel: "EMAIL" });
    expect(res.statusCode).toBe(404);
  });
});
