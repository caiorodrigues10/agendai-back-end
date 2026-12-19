import { describe, it, expect } from "vitest";
import {
  fiscalSettingsSchema,
  issueInvoiceSchema,
  isValidCnpj,
  isValidCpf,
  normalizeDocument,
} from "./invoiceSchema";

// CNPJ numérico válido (DV conferido pelo mod 11): 12.345.678/0001-95.
// (O fixture antigo .../0001-90 NÃO passa no DV e foi corrigido só nestes testes de schema.)
const VALID_CNPJ = "12345678000195";
// CNPJ alfanumérico válido: base AB1234567800 + DV 26 (valor ASCII−48, mod 11).
const VALID_CNPJ_ALNUM = "AB123456780026";
// CPF alfanumérico inválido mesmo com DV correspondente: base AB1234567 + DV 77.
const VALID_CPF_ALNUM = "AB123456777";

const SERVICE_ID_1 = "123e4567-e89b-12d3-a456-426614174000";
const SERVICE_ID_2 = "123e4567-e89b-12d3-a456-426614174001";

const baseSettings = {
  legalName: "Barbearia X",
  cnpj: VALID_CNPJ,
  taxRegime: "MEI" as const,
  state: "SP",
};

function brtDateFromNow(offsetDays: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

describe("documentos: normalização e mod 11 (ASCII−48)", () => {
  it("normaliza máscara/pontuação e preserva letras em maiúsculas", () => {
    expect(normalizeDocument("12.345.678/0001-95")).toBe(VALID_CNPJ);
    expect(normalizeDocument("ab.123.456/7800-26")).toBe(VALID_CNPJ_ALNUM);
    expect(normalizeDocument("111.444.777-35")).toBe("11144477735");
  });

  it("valida CPF numérico com e sem máscara e rejeita DV errado/repetido", () => {
    expect(isValidCpf("111.444.777-35")).toBe(true);
    expect(isValidCpf("52998224725")).toBe(true);
    expect(isValidCpf("11144477736")).toBe(false);
    expect(isValidCpf("111.111.111-11")).toBe(false);
    expect(isValidCpf("00000000000")).toBe(false);
    expect(isValidCpf("123")).toBe(false);
  });

  it("rejeita letras no CPF", () => {
    expect(isValidCpf(VALID_CPF_ALNUM)).toBe(false);
    expect(isValidCpf("AB123456778")).toBe(false);
  });

  it("valida CNPJ numérico e alfanumérico, rejeitando DV errado", () => {
    expect(isValidCnpj(VALID_CNPJ)).toBe(true);
    expect(isValidCnpj("12.345.678/0001-95")).toBe(true);
    expect(isValidCnpj(VALID_CNPJ_ALNUM)).toBe(true);
    expect(isValidCnpj("ab123456780026")).toBe(true);
    expect(isValidCnpj("12345678000190")).toBe(false);
    expect(isValidCnpj("AB123456780027")).toBe(false);
    expect(isValidCnpj("11111111111111")).toBe(false);
  });
});

describe("fiscalSettingsSchema — documentos e códigos", () => {
  it("aceita CNPJ formatado válido e devolve normalizado sem máscara", () => {
    const out = fiscalSettingsSchema.parse({ ...baseSettings, cnpj: "12.345.678/0001-95" });
    expect(out.cnpj).toBe(VALID_CNPJ);
  });

  it("aceita CPF do prestador (Focus) normalizando a máscara", () => {
    const out = fiscalSettingsSchema.parse({ ...baseSettings, cnpj: "529.982.247-25" });
    expect(out.cnpj).toBe("52998224725");
  });

  it("aceita CNPJ alfanumérico (com máscara ou minúsculas) preservando as letras", () => {
    expect(fiscalSettingsSchema.parse({ ...baseSettings, cnpj: "AB.123.456/7800-26" }).cnpj).toBe(
      VALID_CNPJ_ALNUM
    );
    expect(fiscalSettingsSchema.parse({ ...baseSettings, cnpj: "ab123456780026" }).cnpj).toBe(
      VALID_CNPJ_ALNUM
    );
  });

  it("rejeita CNPJ com DV inválido (incl. o fixture antigo ...0001-90)", () => {
    expect(() => fiscalSettingsSchema.parse({ ...baseSettings, cnpj: "12345678000190" })).toThrow(
      /CNPJ/
    );
    expect(() => fiscalSettingsSchema.parse({ ...baseSettings, cnpj: "AB123456780027" })).toThrow(
      /CNPJ/
    );
    expect(() => fiscalSettingsSchema.parse({ ...baseSettings, cnpj: "123" })).toThrow(/CNPJ/);
  });

  it("código municipal é opcional, mas quando informado exige exatos 3 dígitos", () => {
    expect(fiscalSettingsSchema.parse(baseSettings).municipalServiceCode).toBeUndefined();
    expect(
      fiscalSettingsSchema.parse({ ...baseSettings, municipalServiceCode: null })
        .municipalServiceCode
    ).toBeNull();
    expect(
      fiscalSettingsSchema.parse({ ...baseSettings, municipalServiceCode: "" }).municipalServiceCode
    ).toBe("");
    expect(
      fiscalSettingsSchema.parse({ ...baseSettings, municipalServiceCode: "001" })
        .municipalServiceCode
    ).toBe("001");
    for (const bad of ["1", "01", "0001", "12A", "abc"]) {
      expect(() =>
        fiscalSettingsSchema.parse({ ...baseSettings, municipalServiceCode: bad })
      ).toThrow();
    }
  });

  it("código nacional aceita os formatos atuais (4 a 6 dígitos) e rejeita o resto", () => {
    expect(fiscalSettingsSchema.parse(baseSettings).serviceCode).toBe("");
    for (const ok of ["06.01", "0601", "06.01.01", "060101"]) {
      expect(fiscalSettingsSchema.parse({ ...baseSettings, serviceCode: ok }).serviceCode).toBe(ok);
    }
    for (const bad of ["06.1", "1234567", "ABCDEF", "06.01A"]) {
      expect(() => fiscalSettingsSchema.parse({ ...baseSettings, serviceCode: bad })).toThrow();
    }
  });

  it("issRate fica entre 0 e 5 com no máximo duas casas", () => {
    expect(fiscalSettingsSchema.parse(baseSettings).issRate).toBe(0);
    for (const ok of [0, 2, 2.5, 5]) {
      expect(fiscalSettingsSchema.parse({ ...baseSettings, issRate: ok }).issRate).toBe(ok);
    }
    expect(fiscalSettingsSchema.parse({ ...baseSettings, issRate: "2.50" }).issRate).toBe(2.5);
    for (const bad of [5.01, 100, -0.01, 2.505, 2.555]) {
      expect(() => fiscalSettingsSchema.parse({ ...baseSettings, issRate: bad })).toThrow();
    }
  });
});

describe("fiscalSettingsSchema — auto* e serviceTaxes", () => {
  it("autoIssue/autoEmail/autoWhatsapp são booleanos opcionais", () => {
    const out = fiscalSettingsSchema.parse(baseSettings);
    expect(out.autoIssue).toBeUndefined();
    expect(out.autoEmail).toBeUndefined();
    expect(out.autoWhatsapp).toBeUndefined();
    const on = fiscalSettingsSchema.parse({
      ...baseSettings,
      autoIssue: true,
      autoEmail: false,
      autoWhatsapp: true,
    });
    expect(on).toMatchObject({ autoIssue: true, autoEmail: false, autoWhatsapp: true });
    expect(() => fiscalSettingsSchema.parse({ ...baseSettings, autoIssue: "true" })).toThrow();
  });

  it("serviceTaxes aceita entradas válidas (municipal string|null) e omissão", () => {
    expect(fiscalSettingsSchema.parse(baseSettings).serviceTaxes).toBeUndefined();
    expect(fiscalSettingsSchema.parse({ ...baseSettings, serviceTaxes: [] }).serviceTaxes).toEqual(
      []
    );
    const out = fiscalSettingsSchema.parse({
      ...baseSettings,
      serviceTaxes: [
        {
          serviceId: SERVICE_ID_1,
          serviceCode: "06.01",
          municipalServiceCode: "001",
          issRate: 2.5,
        },
        { serviceId: SERVICE_ID_2, serviceCode: "060101", municipalServiceCode: null, issRate: 5 },
      ],
    });
    expect(out.serviceTaxes).toHaveLength(2);
    expect(out.serviceTaxes?.[0]).toMatchObject({
      serviceId: SERVICE_ID_1,
      municipalServiceCode: "001",
      issRate: 2.5,
    });
    expect(out.serviceTaxes?.[1].municipalServiceCode).toBeNull();
  });

  it("serviceTaxes rejeita serviceId duplicado", () => {
    const entry = {
      serviceId: SERVICE_ID_1,
      serviceCode: "06.01",
      municipalServiceCode: "001",
      issRate: 2.5,
    };
    expect(() =>
      fiscalSettingsSchema.parse({
        ...baseSettings,
        serviceTaxes: [entry, { ...entry, serviceCode: "060101", issRate: 3 }],
      })
    ).toThrow(/duplicado/i);
  });

  it("serviceTaxes valida uuid, códigos e issRate de cada item", () => {
    const entry = {
      serviceId: SERVICE_ID_1,
      serviceCode: "06.01",
      municipalServiceCode: "001",
      issRate: 2.5,
    };
    expect(() =>
      fiscalSettingsSchema.parse({
        ...baseSettings,
        serviceTaxes: [{ ...entry, serviceId: "abc" }],
      })
    ).toThrow();
    expect(() =>
      fiscalSettingsSchema.parse({
        ...baseSettings,
        serviceTaxes: [{ ...entry, municipalServiceCode: "01" }],
      })
    ).toThrow();
    expect(() =>
      fiscalSettingsSchema.parse({
        ...baseSettings,
        serviceTaxes: [{ ...entry, serviceCode: "123" }],
      })
    ).toThrow();
    expect(() =>
      fiscalSettingsSchema.parse({ ...baseSettings, serviceTaxes: [{ ...entry, issRate: 5.01 }] })
    ).toThrow();
    expect(() =>
      fiscalSettingsSchema.parse({ ...baseSettings, serviceTaxes: [{ ...entry, issRate: 2.555 }] })
    ).toThrow();
  });
});

describe("issueInvoiceSchema", () => {
  const baseIssue = {
    customerName: "Ana",
    items: [{ description: "Corte", quantity: 1, unitAmountCents: 5000 }],
  };

  it("documento do cliente: vazio vira null; CPF/CNPJ válidos são normalizados", () => {
    expect(
      issueInvoiceSchema.parse({ ...baseIssue, customerDocument: null }).customerDocument
    ).toBeNull();
    expect(
      issueInvoiceSchema.parse({ ...baseIssue, customerDocument: "" }).customerDocument
    ).toBeNull();
    expect(
      issueInvoiceSchema.parse({ ...baseIssue, customerDocument: "111.444.777-35" })
        .customerDocument
    ).toBe("11144477735");
    expect(
      issueInvoiceSchema.parse({ ...baseIssue, customerDocument: "AB.123.456/7800-26" })
        .customerDocument
    ).toBe(VALID_CNPJ_ALNUM);
    expect(() => issueInvoiceSchema.parse({ ...baseIssue, customerDocument: "123" })).toThrow(
      /CPF ou CNPJ/
    );
    expect(() =>
      issueInvoiceSchema.parse({ ...baseIssue, customerDocument: "11144477736" })
    ).toThrow(/CPF ou CNPJ/);
    expect(() =>
      issueInvoiceSchema.parse({ ...baseIssue, customerDocument: "12345678000190" })
    ).toThrow(/CPF ou CNPJ/);
  });

  it("competence é opcional, AAAA-MM-DD real e nunca futura em Brasília", () => {
    expect(issueInvoiceSchema.parse(baseIssue).competence).toBeUndefined();
    expect(issueInvoiceSchema.parse({ ...baseIssue, competence: "2020-01-15" }).competence).toBe(
      "2020-01-15"
    );
    expect(
      issueInvoiceSchema.parse({ ...baseIssue, competence: brtDateFromNow(0) }).competence
    ).toBe(brtDateFromNow(0));
    expect(() => issueInvoiceSchema.parse({ ...baseIssue, competence: brtDateFromNow(1) })).toThrow(
      /futura/
    );
    expect(() => issueInvoiceSchema.parse({ ...baseIssue, competence: "2099-12-31" })).toThrow();
    for (const bad of ["15/01/2020", "2020-13-01", "2020-02-30", "2020-1-5"]) {
      expect(() => issueInvoiceSchema.parse({ ...baseIssue, competence: bad })).toThrow();
    }
  });

  it("items[].serviceId é uuid opcional", () => {
    const ok = issueInvoiceSchema.parse({
      ...baseIssue,
      items: [
        { serviceId: SERVICE_ID_1, description: "Corte", quantity: 1, unitAmountCents: 5000 },
      ],
    });
    expect(ok.items[0].serviceId).toBe(SERVICE_ID_1);
    expect(issueInvoiceSchema.parse(baseIssue).items[0].serviceId).toBeUndefined();
    expect(() =>
      issueInvoiceSchema.parse({
        ...baseIssue,
        items: [{ ...baseIssue.items[0], serviceId: "abc" }],
      })
    ).toThrow();
  });
});
