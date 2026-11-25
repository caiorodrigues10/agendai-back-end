/// <reference types="vitest/globals" />
import { describe, expect, it } from "vitest";
import { minimizeDesignData } from "./contentPolicy";

const ownerData = {
  businessName: "Advocacia Central",
  headline: "Atendimento jurídico",
  services: [
    { name: "Consulta", price: 250, icon: "balance" },
    { name: "Análise", price: null },
  ],
  promo: {
    kind: "percent" as const,
    percent: 20,
    promoLabel: "desconto",
  },
  validUntil: "Válido até 30/11",
  whatsapp: "(11) 99999-0000",
};

describe("minimizeDesignData", () => {
  it("mantém o conteúdo comercial quando o segmento não é restrito", () => {
    expect(minimizeDesignData(ownerData, false)).toEqual(ownerData);
  });

  it("remove preço, promoção e validade em segmento restrito", () => {
    const result = minimizeDesignData(ownerData, true);

    expect(result.businessName).toBe("Advocacia Central");
    expect(result.headline).toBe("Atendimento jurídico");
    expect(result.whatsapp).toBe("(11) 99999-0000");
    expect(result.services).toEqual([
      { name: "Consulta", icon: "balance" },
      { name: "Análise" },
    ]);
    expect(result).not.toHaveProperty("promo");
    expect(result).not.toHaveProperty("validUntil");
    expect(JSON.stringify(result)).not.toContain("250");
    expect(JSON.stringify(result)).not.toContain("desconto");
  });

  it("normaliza dados ausentes para um objeto vazio", () => {
    expect(minimizeDesignData(undefined, true)).toEqual({});
    expect(minimizeDesignData(null, false)).toEqual({});
  });
});
