import { expect, it, vi } from "vitest";
import { FiscalUseCases } from "./fiscalUseCases";

const getConfig = vi.hoisted(() => vi.fn());
vi.mock("./fiscalRepository", () => ({
  FiscalRepository: class {
    getConfig = getConfig;
  },
}));

it("impede configuração, emissão e cancelamento de produção no simulador legado", async () => {
  const uc = new FiscalUseCases();
  const config = { cnpj: "12345678000195", nfeEnvironment: "PRODUCTION" as const, nfeEnabled: true };
  getConfig.mockResolvedValue(config);
  await expect(uc.updateConfig("shop", config)).rejects.toMatchObject({ statusCode: 409 });
  await expect(uc.issueNfe("shop", {
    recipientName: "Teste", recipientDoc: config.cnpj, serviceValue: 30, taxValue: 0,
  })).rejects.toMatchObject({ statusCode: 409 });
  await expect(uc.cancelNfe("shop", "record")).rejects.toMatchObject({ statusCode: 409 });
});
