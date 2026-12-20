import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  ownerBotActionLog: {
    create: vi.fn(),
    findMany: vi.fn(),
  },
}));

vi.mock("@/libs/prismaClient", () => ({ prisma: prismaMock }));

import { OwnerBotRepository } from "./ownerBotRepository";

describe("OwnerBotRepository — fronteira de privacidade", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sanitiza a auditoria antes de persistir", async () => {
    prismaMock.ownerBotActionLog.create.mockResolvedValue({ id: "log-1" });
    const repository = new OwnerBotRepository();

    await repository.logAction({
      barbershopId: "shop-1",
      phoneMasked: "(11) 99999-8888",
      action: "TEST",
      request: {
        raw: "ligar para 11 99999 8888",
        nested: { cliente: { cpf: "123.456.789-01" } },
      },
      result: { email: "maria@example.com" },
      errorMessage: "WhatsApp 5511999998888 indisponível",
    });

    const data = prismaMock.ownerBotActionLog.create.mock.calls[0][0].data;
    expect(data.phoneMasked).toBe("***8888");
    expect(data.request.raw).toBe("ligar para ***8888");
    expect(data.request.nested.cliente.cpf).toBe("***8901");
    expect(data.result.email).toBe("m***@example.com");
    expect(data.errorMessage).not.toContain("5511999998888");
  });

  it("sanitiza registros históricos também na leitura", async () => {
    prismaMock.ownerBotActionLog.findMany.mockResolvedValue([
      {
        id: "log-1",
        action: "TEST",
        status: "SUCCESS",
        phoneMasked: "(11) 99999-8888",
        createdAt: new Date(),
        request: { raw: "CPF 123.456.789-01" },
        result: { email: "maria@example.com" },
        errorMessage: "falha em 11 99999 8888",
        commandId: "test.command",
        riskClass: "WRITE",
        affectedIds: [],
        canUndo: false,
        undoneAt: null,
      },
    ]);
    const repository = new OwnerBotRepository();

    const [log] = await repository.listActionLogs("shop-1");

    expect(log.phoneMasked).toBe("***8888");
    expect((log.request as { raw?: string } | null)?.raw).toBe("CPF ***.***.***-**");
    expect((log.result as { email?: string } | null)?.email).toBe("m***@example.com");
    expect(log.errorMessage).toBe("falha em ***8888");
  });
});
