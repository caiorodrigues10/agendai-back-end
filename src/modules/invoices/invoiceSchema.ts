import { z } from "zod";

const onlyDigits = (v: string) => v.replace(/\D/g, "");

/**
 * Normaliza CPF/CNPJ: remove máscara/pontuação e PRESERVA letras (em maiúsculas),
 * para aceitar também o CNPJ alfanumérico (base com letras + 2 dígitos verificadores).
 */
export function normalizeDocument(value: string): string {
  return value.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
}

/** Valor de cada caractere do documento no cálculo do DV: ASCII − 48 ('0'→0 … '9'→9, 'A'→17 … 'Z'→42). */
const charValue = (doc: string, index: number) => doc.charCodeAt(index) - 48;

function mod11CheckDigit(doc: string, weights: readonly number[]): number {
  const sum = weights.reduce((acc, weight, i) => acc + charValue(doc, i) * weight, 0);
  const remainder = sum % 11;
  return remainder < 2 ? 0 : 11 - remainder;
}

const CPF_WEIGHTS_1 = [10, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const CPF_WEIGHTS_2 = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const CNPJ_WEIGHTS_1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const CNPJ_WEIGHTS_2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;

/**
 * Valida CPF (11) pelo mod 11 oficial, com valor ASCII−48 por caractere.
 * CPF aceita somente dígitos e máscara.
 * Rejeita sequências repetidas (111.111.111-11 etc.), que passariam no mod 11.
 */
export function isValidCpf(raw: string): boolean {
  const doc = normalizeDocument(raw);
  if (doc.length !== 11) return false;
  if (!/^\d{11}$/.test(doc)) return false;
  if (/^([0-9A-Z])\1{10}$/.test(doc)) return false;
  if (mod11CheckDigit(doc, CPF_WEIGHTS_1) !== Number(doc[9])) return false;
  return mod11CheckDigit(doc, CPF_WEIGHTS_2) === Number(doc[10]);
}

/**
 * Valida CNPJ (14) pelo mod 11 oficial, com valor ASCII−48 por caractere.
 * Aceita máscara e o formato alfanumérico (12 primeiros caracteres 0-9/A-Z; DVs numéricos).
 * Rejeita sequências repetidas.
 */
export function isValidCnpj(raw: string): boolean {
  const doc = normalizeDocument(raw);
  if (doc.length !== 14) return false;
  if (!/^[0-9A-Z]{12}\d{2}$/.test(doc)) return false;
  if (/^([0-9A-Z])\1{13}$/.test(doc)) return false;
  if (mod11CheckDigit(doc, CNPJ_WEIGHTS_1) !== Number(doc[12])) return false;
  return mod11CheckDigit(doc, CNPJ_WEIGHTS_2) === Number(doc[13]);
}

/** CPF ou CNPJ válido, conforme o comprimento normalizado (11 ou 14). */
export function isValidCpfOrCnpj(raw: string): boolean {
  const doc = normalizeDocument(raw);
  if (doc.length === 11) return isValidCpf(doc);
  if (doc.length === 14) return isValidCnpj(doc);
  return false;
}

/**
 * Código nacional (LC 116): 4 a 6 dígitos, aceitando os formatos atuais com
 * pontuação (ex.: "06.01", "0601", "06.01.01", "060101").
 */
export function isValidNationalServiceCode(value: string): boolean {
  const trimmed = value.trim();
  if (!/^\d[\d.\-/ ]*$/.test(trimmed)) return false;
  const digits = onlyDigits(trimmed);
  return digits.length >= 4 && digits.length <= 6;
}

/** Código municipal: exatamente 3 dígitos (ex.: "001"). */
export function isValidMunicipalServiceCode(value: string): boolean {
  return /^\d{3}$/.test(value.trim());
}

const nationalServiceCode = (allowEmpty: boolean) =>
  z
    .string()
    .trim()
    .max(20)
    .refine(
      (v) => (allowEmpty && v === "") || isValidNationalServiceCode(v),
      "Código nacional inválido (4 a 6 dígitos)"
    );

/** Alíquota de ISS: 0 a 5 (%), com no máximo duas casas decimais. */
const issRateSchema = z.coerce
  .number()
  .min(0, "Alíquota ISS deve estar entre 0 e 5")
  .max(5, "Alíquota ISS deve estar entre 0 e 5")
  .refine(
    (v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9,
    "Alíquota ISS deve ter no máximo duas casas decimais"
  );

export const TAX_REGIMES = ["MEI", "SIMPLES_NACIONAL", "LUCRO_PRESUMIDO", "LUCRO_REAL"] as const;

/** Status que o front conhece. O banco guarda mais granularidade (ver `toFrontStatus`). */
export const FRONT_STATUSES = ["DRAFT", "PROCESSING", "ISSUED", "REJECTED", "CANCELED"] as const;
export type FrontInvoiceStatus = (typeof FRONT_STATUSES)[number];

/** Tributação de um serviço específico dentro da configuração fiscal. */
export const serviceTaxeSchema = z.object({
  serviceId: z.string().uuid("Serviço inválido"),
  serviceCode: nationalServiceCode(true),
  municipalServiceCode: z
    .string()
    .trim()
    .regex(/^\d{3}$/, "Código municipal inválido (exatos 3 dígitos)")
    .or(z.literal(""))
    .nullable()
    .optional(),
  issRate: issRateSchema,
});
export type ServiceTaxeInput = z.infer<typeof serviceTaxeSchema>;

/** Lista de tributações por serviço; rejeita `serviceId` duplicado (comparação sem diferenciar caixa). */
export const serviceTaxesSchema = z.array(serviceTaxeSchema).superRefine((items, ctx) => {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const key = item.serviceId.toLowerCase();
    if (seen.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Serviço duplicado em serviceTaxes",
        path: [index, "serviceId"],
      });
    }
    seen.add(key);
  });
});

export const fiscalSettingsSchema = z.object({
  // O front não envia estes três: na primeira gravação a emissão nasce ativa, com provedor simulado.
  enabled: z.boolean().optional(),
  provider: z.enum(["SIMULATED", "NOTAAS", "FOCUS_NFE"]).optional(),
  environment: z.enum(["HOMOLOGATION", "PRODUCTION"]).optional(),
  /** Chave de PROJETO da Notaas (`ntaas_...`). Omitida/vazia = mantém a chave já salva. */
  notaasApiKey: z
    .string()
    .optional()
    .transform((v) => v?.trim() || undefined)
    .refine(
      (v) => v === undefined || /^ntaas_(?!org_)[A-Za-z0-9_-]{8,}$/.test(v),
      "Chave inválida: use a chave de projeto da Notaas (começa com ntaas_), não o token de organização"
    ),
  legalName: z.string().trim().min(1, "Informe a razão social").max(200),
  /**
   * Documento do prestador. O nome do campo (`cnpj`) é legado: aceita CPF ou CNPJ.
   * A Notaas continua exigindo CNPJ (validado no caso de uso); a Focus aceita os dois.
   */
  cnpj: z
    .string()
    .transform(normalizeDocument)
    .refine(isValidCpfOrCnpj, "Documento inválido: informe CPF (11) ou CNPJ (14)"),
  municipalRegistration: z.string().trim().max(30).default(""),
  taxRegime: z.enum(TAX_REGIMES),
  serviceCode: nationalServiceCode(true).default(""),
  municipalServiceCode: z
    .string()
    .trim()
    .regex(/^\d{3}$/, "Código municipal inválido (exatos 3 dígitos)")
    .or(z.literal(""))
    .nullable()
    .optional(),
  issRate: issRateSchema.default(0),
  autoIssue: z.boolean().optional(),
  autoEmail: z.boolean().optional(),
  autoWhatsapp: z.boolean().optional(),
  serviceTaxes: serviceTaxesSchema.optional(),
  city: z.string().trim().max(80).default(""),
  state: z
    .string()
    .trim()
    .length(2, "Use a sigla da UF")
    .transform((v) => v.toUpperCase()),
  /** Token da Focus NFe. Omitido/vazio = mantém o token já salvo. */
  focusNfeApiToken: z
    .string()
    .trim()
    .min(8, "Token da Focus NFe muito curto")
    .max(500)
    .optional()
    .or(z.literal("").transform(() => undefined)),
  /** Código IBGE (7 dígitos) do município do prestador/prestação. */
  municipalityCode: z
    .string()
    .trim()
    .regex(/^\d{7}$/, "Código IBGE inválido (7 dígitos)")
    .optional()
    .or(z.literal("").transform(() => undefined)),
  focusNfeSerie: z.coerce.number().int().min(1).max(49999).optional(),
  focusNfeSimplesNacionalOption: z.coerce
    .number()
    .int()
    .refine((v) => [1, 2, 3].includes(v), "Use 1 (não optante), 2 (MEI) ou 3 (ME/EPP)")
    .nullable()
    .optional(),
  focusNfeRegimeEspecialTributacao: z.coerce
    .number()
    .int()
    .refine((v) => [0, 1, 2, 3, 4, 5, 6, 9].includes(v), "Regime especial inválido (0–6 ou 9)")
    .nullable()
    .optional(),
  focusNfeTributacaoIss: z.coerce
    .number()
    .int()
    .refine((v) => [1, 2, 3, 4].includes(v), "Tributação do ISSQN inválida (1–4)")
    .nullable()
    .optional(),
  /** Declaração do usuário (não é verificação oficial). */
  focusNfePrestadorDeclared: z.boolean().optional(),
  /** Declaração do usuário de cadastro do CPF autônomo no CNC (não é verificação oficial). */
  focusNfeCncDeclared: z.boolean().optional(),
});

export const invoiceXmlQuerySchema = z.object({
  type: z.enum(["emission", "cancel"]).default("emission"),
});

const optionalText = (max: number) => z.string().trim().max(max).nullish();

/** Data de hoje em Brasília (America/Sao_Paulo) como AAAA-MM-DD, para comparar com a competência. */
function todayInBrt(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Competência: data real AAAA-MM-DD, nunca futura em Brasília. */
const competenceSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Competência inválida (use AAAA-MM-DD)")
  .refine((v) => {
    const [year, month, day] = v.split("-").map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    );
  }, "Competência inválida (use AAAA-MM-DD)")
  .refine((v) => v <= todayInBrt(), "Competência não pode ser futura");

export const issueInvoiceSchema = z.object({
  appointmentId: z.string().uuid().nullish(),
  competence: competenceSchema.nullish(),
  customerName: z.string().trim().min(1, "Informe o nome do cliente").max(200),
  /** Vazio/nulo = consumidor final. Normaliza máscara preservando letras (maiúsculas). */
  customerDocument: z
    .string()
    .nullish()
    .transform((v) => normalizeDocument(v ?? ""))
    .refine((v) => v.length === 0 || isValidCpfOrCnpj(v), "CPF ou CNPJ inválido")
    .transform((v) => (v ? v : null)),
  customerEmail: optionalText(200)
    .refine((v) => !v || z.string().email().safeParse(v).success, "E-mail inválido")
    .transform((v) => (v ? v : null)),
  items: z
    .array(
      z.object({
        serviceId: z.string().uuid().nullish(),
        description: z.string().trim().min(1).max(200),
        quantity: z.number().int().min(1).max(999),
        /** Centavos. */
        unitAmountCents: z.number().int().positive().max(99_999_999),
      })
    )
    .min(1, "Adicione ao menos um item")
    .max(20),
});

export const cancelInvoiceSchema = z.object({
  // A Notaas/município aceitam motivo de 15 a 255 caracteres.
  reason: z
    .string()
    .trim()
    .min(15, "Informe o motivo (mín. 15 caracteres)")
    .max(255, "Motivo muito longo (máx. 255 caracteres)"),
});

/**
 * Reenvio de nota (Fase 2): corpo opcional com o destinatário.
 * Sem `to`, o back usa o e-mail/telefone do cliente da nota.
 */
export const resendEmailSchema = z.object({
  to: z
    .string()
    .trim()
    .max(320)
    .optional()
    .refine((v) => !v || z.string().email().safeParse(v).success, "E-mail inválido")
    .transform((v) => (v ? v.toLowerCase() : undefined)),
});

/**
 * Telefone BR: devolve `55` + DDD + número (12–13 dígitos) ou `null`.
 * Aceita com ou sem DDI 55 e com pontuação/máscara.
 */
export function normalizeBrazilPhone(value: string): string | null {
  let digits = value.replace(/\D/g, "");
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  if (digits.length !== 12 && digits.length !== 13) return null;
  const ddd = Number(digits.slice(2, 4));
  if (ddd < 11 || ddd > 99) return null;
  const local = digits.slice(4);
  if (local.length !== 8 && local.length !== 9) return null;
  return digits;
}

export const resendWhatsAppSchema = z.object({
  to: z
    .string()
    .trim()
    .max(24)
    .optional()
    .refine(
      (v) => !v || normalizeBrazilPhone(v) !== null,
      "Telefone inválido (informe DDD + número)"
    )
    .transform((v) => (v ? v : undefined)),
});

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}/, "Data inválida (use AAAA-MM-DD)")
  .refine((v) => !Number.isNaN(Date.parse(v.slice(0, 10))), "Data inválida");

export const listInvoicesQuerySchema = z.object({
  accounting: z.literal("true").optional(),
  status: z.enum([...FRONT_STATUSES, "CANCEL_PENDING"] as const).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type FiscalSettingsInput = z.infer<typeof fiscalSettingsSchema>;
export type IssueInvoiceInput = z.infer<typeof issueInvoiceSchema>;
export type ListInvoicesQuery = z.infer<typeof listInvoicesQuerySchema>;
