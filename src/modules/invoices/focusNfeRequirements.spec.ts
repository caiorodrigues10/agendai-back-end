import { describe, it, expect } from "vitest";
import {
  evaluateFocusNfeRequirements,
  focusDocumentKind,
  isFocusMunicipalityCode,
  isFocusServiceCode,
  pendingFocusRequirements,
  type FocusSettingsLike,
} from "./focusNfeRequirements";

const CPF = "52998224725";
const CNPJ = "12345678000195";

const base: FocusSettingsLike = {
  document: CNPJ,
  apiTokenConfigured: true,
  municipalityCode: "4106902",
  simplesNacionalOption: 1,
  regimeEspecialTributacao: 0,
  tributacaoIss: 1,
  prestadorDeclared: true,
  cncDeclared: false,
  municipalRegistration: null,
};

const byKey = (settings: FocusSettingsLike, context = {}) =>
  Object.fromEntries(evaluateFocusNfeRequirements(settings, context).map((r) => [r.key, r]));

describe("focusNfeRequirements", () => {
  it("documento válido NÃO presume cadastro/habilitação na Focus", () => {
    const reqs = byKey({ ...base, prestadorDeclared: false });
    expect(reqs.prestador_document.status).toBe("OK");
    expect(reqs.prestador_registration.status).toBe("PENDING");
  });

  it("declaração do usuário é DECLARED, nunca verificada", () => {
    const reqs = byKey({ ...base, prestadorDeclared: true });
    expect(reqs.prestador_registration.status).toBe("DECLARED");
    expect(reqs.prestador_registration.detail).toMatch(/não foi verificado/i);
  });

  it("token presente é NOT_VERIFIED; ausente é PENDING", () => {
    expect(byKey(base).focus_token.status).toBe("NOT_VERIFIED");
    expect(byKey({ ...base, apiTokenConfigured: false }).focus_token.status).toBe("PENDING");
  });

  it("CPF autônomo sem CNC/IM fica PENDENTE; com declaração fica DECLARED", () => {
    expect(byKey({ ...base, document: CPF }).cnc_registration.status).toBe("PENDING");
    expect(byKey({ ...base, document: CPF, cncDeclared: true }).cnc_registration.status).toBe(
      "DECLARED"
    );
    expect(
      byKey({ ...base, document: CPF, municipalRegistration: "123" }).cnc_registration.status
    ).toBe("DECLARED");
  });

  it("CNPJ não exige requisito de CNC", () => {
    expect(byKey({ ...base, document: CNPJ }).cnc_registration).toBeUndefined();
  });

  it("a lista de pendências some quando tudo é atendido e volta se algo voltar a faltar", () => {
    const all = evaluateFocusNfeRequirements(base, {
      serviceCode: "060101",
      recipientDoc: CPF,
    });
    expect(pendingFocusRequirements(all)).toEqual([]);

    const missing = evaluateFocusNfeRequirements(
      { ...base, simplesNacionalOption: null },
      { serviceCode: "060101", recipientDoc: CPF }
    );
    expect(pendingFocusRequirements(missing).map((r) => r.key)).toEqual([
      "simples_nacional_option",
    ]);
  });

  it("no contexto de emissão exige serviço de 6 dígitos e documento do tomador", () => {
    const reqs = byKey(base, { serviceCode: "1.01", recipientDoc: "" });
    expect(reqs.service_code.status).toBe("PENDING");
    expect(reqs.tomador_document.status).toBe("PENDING");
    const ok = byKey(base, { serviceCode: "060101", recipientDoc: CNPJ });
    expect(ok.service_code.status).toBe("OK");
    expect(ok.tomador_document.status).toBe("OK");
  });

  it("distingue CPF de CNPJ e recusa CNPJ alfanumérico na Focus", () => {
    expect(focusDocumentKind(CPF)).toBe("CPF");
    expect(focusDocumentKind(CNPJ)).toBe("CNPJ");
    expect(focusDocumentKind("AB123456780026")).toBeNull();
    expect(focusDocumentKind("123")).toBeNull();
  });

  it("valida município (7 dígitos) e código de serviço (6 dígitos)", () => {
    expect(isFocusMunicipalityCode("4106902")).toBe(true);
    expect(isFocusMunicipalityCode("410690")).toBe(false);
    expect(isFocusServiceCode("06.01.01")).toBe(true);
    expect(isFocusServiceCode("1.01")).toBe(false);
  });
});
