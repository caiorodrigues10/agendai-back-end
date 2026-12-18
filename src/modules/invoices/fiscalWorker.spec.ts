import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FiscalTask } from "@prisma/client";

/**
 * Regras do envio automático no worker fiscal (sem envio real, tudo mockado):
 *  · não consome o limite de reenvio manual (o use case é dublê aqui);
 *  · falha reagenda em HORAS (WhatsApp desconectado/PDF indisponível não pode
 *    esgotar as 5 tentativas em minutos) sem afetar a emissão;
 *  · toggle desligado limpa o PENDING e conclui sem enviar;
 *  · 5ª falha grava FAILED na nota e avisa o dono uma única vez.
 */

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  taskUpdateMany: vi.fn(),
  taskFind: vi.fn(),
  invoiceFindFirst: vi.fn(),
  invoiceUpdate: vi.fn(),
  invoiceUpdateMany: vi.fn(),
  userFindFirst: vi.fn(),
  appointmentFindFirst: vi.fn(),
  transaction: vi.fn(),
  autoResend: vi.fn(),
  processIssue: vi.fn(),
  issue: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    taxInvoiceSettings: { findUnique: mocks.settings },
    fiscalTask: { updateMany: mocks.taskUpdateMany, findUniqueOrThrow: mocks.taskFind },
    taxInvoice: {
      findFirst: mocks.invoiceFindFirst,
      update: mocks.invoiceUpdate,
      updateMany: mocks.invoiceUpdateMany,
    },
    user: { findFirst: mocks.userFindFirst },
    appointment: { findFirst: mocks.appointmentFindFirst },
    $transaction: mocks.transaction,
  },
}));
vi.mock("./invoiceUseCases", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./invoiceUseCases")>();
  return {
    ...actual,
    // `new InvoiceUseCases()` no worker: implementação precisa ser function.
    InvoiceUseCases: vi.fn(function InvoiceUseCasesMock() {
      return {
        autoResend: mocks.autoResend,
        processIssue: mocks.processIssue,
        issue: mocks.issue,
      };
    }),
  };
});
vi.mock("./invoiceResendChannels", () => ({
  invoiceResendChannels: { sendEmail: mocks.sendEmail },
}));
vi.mock("./fiscalAdmin", () => ({ verifyProject: vi.fn() }));
vi.mock("bullmq", () => ({ Queue: vi.fn(), Worker: vi.fn() }));
vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: vi.fn(),
  getQueueRedisConnection: vi.fn(),
  getApiRedisConnection: vi.fn(),
  closeRedisConnections: vi.fn(),
  warmupApiRedis: vi.fn(),
}));
vi.mock("@/shared/infra/queue/workerConcurrency", () => ({ runWorkerJob: vi.fn() }));

import { handleFiscalTask } from "./fiscalWorker";

process.env.INTEGRATION_ENCRYPTION_KEY = "a".repeat(64);

const prismaMock = {
  taxInvoiceSettings: { findUnique: mocks.settings },
  fiscalTask: { updateMany: mocks.taskUpdateMany, findUniqueOrThrow: mocks.taskFind },
  taxInvoice: {
    findFirst: mocks.invoiceFindFirst,
    update: mocks.invoiceUpdate,
    updateMany: mocks.invoiceUpdateMany,
  },
  user: { findFirst: mocks.userFindFirst },
  appointment: { findFirst: mocks.appointmentFindFirst },
  $transaction: mocks.transaction,
};

function makeTask(over: Partial<FiscalTask> = {}): FiscalTask {
  return {
    id: "EMAIL-i1",
    barbershopId: "shop",
    sourceId: "i1",
    kind: "EMAIL",
    attempts: 0,
    availableAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    issuer: null,
    ...over,
  };
}

const baseSettings = {
  enabled: true,
  provider: "NOTAAS",
  autoIssue: true,
  autoEmail: true,
  autoWhatsapp: true,
  certificateExpiresAt: null,
};

/** Última reprogramação de falha observada (data do catch do handleFiscalTask). */
let lastFailure: { data: Record<string, any> } | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  lastFailure = null;
  mocks.settings.mockResolvedValue(baseSettings);
  mocks.taskFind.mockResolvedValue(makeTask());
  mocks.taskUpdateMany.mockImplementation(async (args: { data: Record<string, unknown> }) => {
    if (args.data && "attempts" in args.data) {
      lastFailure = args;
      return { count: 1 };
    }
    if (args.data && "completedAt" in args.data) return { count: 1 };
    return { count: 1 }; // claim
  });
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(prismaMock)
  );
  mocks.invoiceFindFirst.mockResolvedValue(null);
  mocks.invoiceUpdate.mockResolvedValue({});
  mocks.invoiceUpdateMany.mockResolvedValue({ count: 1 });
  mocks.userFindFirst.mockResolvedValue(null);
  mocks.autoResend.mockResolvedValue({ channel: "EMAIL", sent: true });
  mocks.processIssue.mockResolvedValue({});
  mocks.sendEmail.mockResolvedValue({ ok: true });
});

describe("fiscalWorker — envio automático", () => {
  it("falha na 1ª tentativa reagenda em 1 hora (não em minutos)", async () => {
    mocks.autoResend.mockRejectedValue(new Error("WhatsApp desconectado"));

    const before = Date.now();
    await handleFiscalTask("EMAIL-i1");

    expect(mocks.autoResend).toHaveBeenCalledWith("shop", "i1", "EMAIL");
    expect(lastFailure?.data.attempts).toBe(1);
    const delay = (lastFailure!.data.availableAt as Date).getTime() - before;
    expect(delay).toBeGreaterThanOrEqual(3600000);
    expect(delay).toBeLessThan(3600000 + 120000);
    // Ainda não há estado definitivo: a nota segue pendente.
    expect(mocks.invoiceUpdate).not.toHaveBeenCalled();
  });

  it("falha na 2ª tentativa do WhatsApp reagenda em 2 horas", async () => {
    mocks.taskFind.mockResolvedValue(makeTask({ id: "WHATSAPP-i1", kind: "WHATSAPP", attempts: 1 }));
    mocks.autoResend.mockRejectedValue(new Error("PDF indisponível"));

    const before = Date.now();
    await handleFiscalTask("WHATSAPP-i1");

    expect(mocks.autoResend).toHaveBeenCalledWith("shop", "i1", "WHATSAPP");
    const delay = (lastFailure!.data.availableAt as Date).getTime() - before;
    expect(delay).toBeGreaterThanOrEqual(7200000);
    expect(delay).toBeLessThan(7200000 + 120000);
  });

  it("tarefas de emissão mantêm o backoff curto (não passam a ser horárias)", async () => {
    mocks.taskFind.mockResolvedValue(makeTask({ id: "issue-i1-1", kind: "issue" }));
    mocks.processIssue.mockRejectedValue(new Error("timeout"));

    const before = Date.now();
    await handleFiscalTask("issue-i1-1");

    expect(mocks.processIssue).toHaveBeenCalledWith("shop", "i1", 1);
    const delay = (lastFailure!.data.availableAt as Date).getTime() - before;
    expect(delay).toBeGreaterThanOrEqual(60000);
    expect(delay).toBeLessThan(300000);
  });

  it("toggle desligado limpa o PENDING, conclui a tarefa e não envia", async () => {
    mocks.taskFind.mockResolvedValue(makeTask({ id: "WHATSAPP-i1", kind: "WHATSAPP" }));
    mocks.settings.mockResolvedValue({ ...baseSettings, autoWhatsapp: false });
    mocks.invoiceFindFirst.mockResolvedValue({
      autoDelivery: { WHATSAPP: { status: "PENDING" } },
    });

    await handleFiscalTask("WHATSAPP-i1");

    expect(mocks.autoResend).not.toHaveBeenCalled();
    expect(mocks.invoiceUpdate).toHaveBeenCalledWith({
      where: { id: "i1" },
      data: { autoDelivery: {} },
    });
    expect(mocks.taskUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ completedAt: expect.any(Date) }) })
    );
  });

  it("provedor/emissão desativados também limpam o PENDING sem enviar", async () => {
    mocks.settings.mockResolvedValue({ ...baseSettings, provider: "SIMULATED" });
    mocks.invoiceFindFirst.mockResolvedValue({
      autoDelivery: { EMAIL: { status: "PENDING" } },
    });

    await handleFiscalTask("EMAIL-i1");

    expect(mocks.autoResend).not.toHaveBeenCalled();
    expect(mocks.invoiceUpdate).toHaveBeenCalledWith({
      where: { id: "i1" },
      data: { autoDelivery: {} },
    });
  });

  it("toggle desligado preserva o SENT já gravado (não reabre nem reenvia)", async () => {
    mocks.settings.mockResolvedValue({ ...baseSettings, autoEmail: false });
    mocks.invoiceFindFirst.mockResolvedValue({
      autoDelivery: { EMAIL: { status: "SENT" } },
    });

    await handleFiscalTask("EMAIL-i1");

    expect(mocks.autoResend).not.toHaveBeenCalled();
    expect(mocks.invoiceUpdate).not.toHaveBeenCalled();
  });

  it("5ª falha grava FAILED na nota e avisa o dono uma única vez com a chave da tarefa", async () => {
    mocks.taskFind.mockResolvedValue(makeTask({ attempts: 4 }));
    mocks.autoResend.mockRejectedValue(new Error("sem PDF"));
    mocks.invoiceFindFirst.mockResolvedValue({
      autoDelivery: { EMAIL: { status: "PENDING" } },
    });
    mocks.userFindFirst.mockResolvedValue({ email: "dono@salao.com" });

    await handleFiscalTask("EMAIL-i1");

    expect(mocks.invoiceUpdate).toHaveBeenCalledWith({
      where: { id: "i1" },
      data: { autoDelivery: { EMAIL: expect.objectContaining({ status: "FAILED" }) } },
    });
    expect(mocks.userFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ role: "OWNER" }) })
    );
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    const email = mocks.sendEmail.mock.calls[0][0];
    expect(email.to).toBe("dono@salao.com");
    expect(email.idempotencyKey).toBe("EMAIL-i1");
    expect(email.text).toMatch(/cinco tentativas/);
    expect(email.text).not.toMatch(/Error|stack|internal/i);

    // A 5ª falha não volta a ser processada (o claim exige attempts < 5).
    mocks.taskUpdateMany.mockImplementationOnce(async () => ({ count: 0 }));
    await handleFiscalTask("EMAIL-i1");
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
  });

  it("falha definitiva sem e-mail verificado do dono só grava o estado (sem quebrar)", async () => {
    mocks.taskFind.mockResolvedValue(makeTask({ kind: "WHATSAPP", attempts: 4 }));
    mocks.autoResend.mockRejectedValue(new Error("conexão caiu"));
    mocks.invoiceFindFirst.mockResolvedValue({
      autoDelivery: { WHATSAPP: { status: "PENDING" } },
    });
    mocks.userFindFirst.mockResolvedValue(null);

    await expect(handleFiscalTask("WHATSAPP-i1")).resolves.toBeUndefined();

    expect(mocks.invoiceUpdate).toHaveBeenCalledWith({
      where: { id: "i1" },
      data: { autoDelivery: { WHATSAPP: expect.objectContaining({ status: "FAILED" }) } },
    });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});
