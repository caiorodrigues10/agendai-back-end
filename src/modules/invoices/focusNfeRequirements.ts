import { isValidCpfOrCnpj, normalizeDocument } from "./invoiceSchema";

/**
 * Prontidão LOCAL para emitir pela Focus NFe (NFS-e Nacional).
 *
 * Nada aqui é verificação oficial: a Focus não expõe, no contrato documentado da
 * NFS-e Nacional, um endpoint de consulta de cadastro/habilitação do prestador.
 * Por isso os estados distinguem:
 * - PENDING      → sabemos que falta um dado (bloqueia a emissão);
 * - NOT_VERIFIED → o dado existe, mas não é possível confirmá-lo localmente;
 * - DECLARED     → o usuário afirmou o fato; não é confirmação oficial;
 * - OK           → o dado local está presente e no formato documentado.
 */
export type FocusRequirementStatus = "OK" | "PENDING" | "NOT_VERIFIED" | "DECLARED";

export interface FocusRequirement {
  key: string;
  label: string;
  status: FocusRequirementStatus;
  detail?: string;
}

export interface FocusSettingsLike {
  /** CPF ou CNPJ do prestador, com ou sem máscara. */
  document: string;
  apiTokenConfigured: boolean;
  municipalityCode?: string | null;
  simplesNacionalOption?: number | null;
  regimeEspecialTributacao?: number | null;
  tributacaoIss?: number | null;
  prestadorDeclared?: boolean;
  cncDeclared?: boolean;
  municipalRegistration?: string | null;
}

export interface FocusEmissionContext {
  /** Código nacional do serviço (snapshot da nota). */
  serviceCode?: string | null;
  /** CPF/CNPJ do tomador (a Focus documenta o documento do tomador como obrigatório). */
  recipientDoc?: string | null;
}

const onlyDigits = (v: string) => v.replace(/\D/g, "");

/** A Focus documenta `codigo_tributacao_nacional_iss` como String[6]. */
export function isFocusServiceCode(value: string | null | undefined): boolean {
  return /^\d{6}$/.test(onlyDigits(value ?? ""));
}

/** Código IBGE de município: exatamente 7 dígitos. */
export function isFocusMunicipalityCode(value: string | null | undefined): boolean {
  return /^\d{7}$/.test((value ?? "").trim());
}

/**
 * Documento aceito pela Focus: CPF (11 dígitos) ou CNPJ (14 dígitos, numérico).
 * O CNPJ alfanumérico é válido para a Notaas, mas o contrato da Focus o descreve
 * como Integer[14]; por isso aqui ele NÃO é aceito.
 */
export function focusDocumentKind(document: string): "CPF" | "CNPJ" | null {
  const doc = normalizeDocument(document ?? "");
  if (!isValidCpfOrCnpj(doc)) return null;
  if (doc.length === 11) return "CPF";
  if (doc.length === 14 && /^\d{14}$/.test(doc)) return "CNPJ";
  return null;
}

export function evaluateFocusNfeRequirements(
  settings: FocusSettingsLike,
  context: FocusEmissionContext = {}
): FocusRequirement[] {
  const docKind = focusDocumentKind(settings.document);
  const requirements: FocusRequirement[] = [];

  requirements.push(
    settings.apiTokenConfigured
      ? {
          key: "focus_token",
          label: "Token da Focus NFe",
          status: "NOT_VERIFIED",
          detail: "Presente na configuração; só a própria Focus valida o token no envio.",
        }
      : { key: "focus_token", label: "Token da Focus NFe", status: "PENDING" }
  );

  requirements.push(
    docKind
      ? { key: "prestador_document", label: `Documento do prestador (${docKind})`, status: "OK" }
      : {
          key: "prestador_document",
          label: "CPF ou CNPJ do prestador",
          status: "PENDING",
          detail: "Informe um CPF (11 dígitos) ou CNPJ numérico (14 dígitos).",
        }
  );

  // Ter CPF/CNPJ não confirma cadastro nem habilitação na Focus.
  requirements.push(
    settings.prestadorDeclared
      ? {
          key: "prestador_registration",
          label: "Cadastro/habilitação do prestador na Focus",
          status: "DECLARED",
          detail: "Declarado pelo usuário; não foi verificado por esta API.",
        }
      : {
          key: "prestador_registration",
          label: "Cadastro/habilitação do prestador na Focus",
          status: "PENDING",
          detail: "O documento informado não confirma cadastro ou habilitação na Focus.",
        }
  );

  requirements.push(
    isFocusMunicipalityCode(settings.municipalityCode)
      ? { key: "municipality_code", label: "Código IBGE do município", status: "OK" }
      : {
          key: "municipality_code",
          label: "Código IBGE do município (7 dígitos)",
          status: "PENDING",
        }
  );

  const option = settings.simplesNacionalOption;
  requirements.push(
    option === 1 || option === 2 || option === 3
      ? { key: "simples_nacional_option", label: "Opção do Simples Nacional", status: "OK" }
      : {
          key: "simples_nacional_option",
          label: "Opção do Simples Nacional (1, 2 ou 3)",
          status: "PENDING",
        }
  );

  const regime = settings.regimeEspecialTributacao;
  requirements.push(
    regime !== null && regime !== undefined && [0, 1, 2, 3, 4, 5, 6, 9].includes(regime)
      ? { key: "regime_especial", label: "Regime especial de tributação", status: "OK" }
      : {
          key: "regime_especial",
          label: "Regime especial de tributação (0–6 ou 9)",
          status: "PENDING",
        }
  );

  const iss = settings.tributacaoIss;
  requirements.push(
    iss !== null && iss !== undefined && [1, 2, 3, 4].includes(iss)
      ? { key: "tributacao_iss", label: "Tributação do ISSQN", status: "OK" }
      : { key: "tributacao_iss", label: "Tributação do ISSQN (1–4)", status: "PENDING" }
  );

  // Só faz sentido pedir o código do serviço no contexto de emissão.
  if ("serviceCode" in context) {
    requirements.push(
      isFocusServiceCode(context.serviceCode)
        ? { key: "service_code", label: "Código nacional do serviço", status: "OK" }
        : {
            key: "service_code",
            label: "Código nacional do serviço com 6 dígitos",
            status: "PENDING",
            detail: "A Focus documenta o campo como String[6].",
          }
    );
  }

  if ("recipientDoc" in context) {
    requirements.push(
      isValidCpfOrCnpj(context.recipientDoc ?? "")
        ? { key: "tomador_document", label: "CPF/CNPJ do tomador", status: "OK" }
        : {
            key: "tomador_document",
            label: "CPF/CNPJ do tomador",
            status: "PENDING",
            detail: "O contrato da Focus documenta o documento do tomador como obrigatório.",
          }
    );
  }

  // CPF autônomo: o cadastro pelo município no CNC é tratado como requisito.
  // A inscrição municipal informada (ou a declaração do usuário) apenas ATENDE
  // localmente esse requisito; não é confirmação oficial de cadastro no CNC.
  if (docKind === "CPF") {
    const attested =
      Boolean(settings.municipalRegistration?.trim()) || Boolean(settings.cncDeclared);
    requirements.push(
      attested
        ? {
            key: "cnc_registration",
            label: "Cadastro do CPF autônomo pelo município (CNC)",
            status: "DECLARED",
            detail:
              "Atendido por inscrição municipal informada ou declaração do usuário; não verificado oficialmente.",
          }
        : {
            key: "cnc_registration",
            label: "Cadastro do CPF autônomo pelo município (CNC)",
            status: "PENDING",
            detail:
              "Para CPF autônomo, o cadastro pelo município no CNC é requisito. Não é possível verificá-lo aqui.",
          }
    );
  }

  // O certificado da Focus é gerenciado no painel dela; não há como verificá-lo nesta API.
  requirements.push({
    key: "focus_certificate",
    label: "Certificado digital no painel da Focus",
    status: "NOT_VERIFIED",
    detail: "Gerenciado pela Focus; esta API não verifica o certificado.",
  });

  return requirements;
}

/** Pendências que bloqueiam a emissão (as não verificadas NÃO bloqueiam). */
export function pendingFocusRequirements(requirements: FocusRequirement[]): FocusRequirement[] {
  return requirements.filter((r) => r.status === "PENDING");
}
