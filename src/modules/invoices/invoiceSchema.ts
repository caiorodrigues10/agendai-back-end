import { z } from "zod";

const onlyDigits = (v: string) => v.replace(/\D/g, "");

export const TAX_REGIMES = ["MEI", "SIMPLES_NACIONAL", "LUCRO_PRESUMIDO", "LUCRO_REAL"] as const;

/** Status que o front conhece. O banco guarda mais granularidade (ver `toFrontStatus`). */
export const FRONT_STATUSES = ["DRAFT", "PROCESSING", "ISSUED", "REJECTED", "CANCELED"] as const;
export type FrontInvoiceStatus = (typeof FRONT_STATUSES)[number];

export const fiscalSettingsSchema = z.object({
  // O front não envia estes três: na primeira gravação a emissão nasce ativa, com provedor simulado.
  enabled: z.boolean().optional(),
  provider: z.enum(["SIMULATED", "NOTAAS"]).optional(),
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
  cnpj: z
    .string()
    .transform(onlyDigits)
    .refine((v) => v.length === 14, "CNPJ deve ter 14 dígitos"),
  municipalRegistration: z.string().trim().max(30).default(""),
  taxRegime: z.enum(TAX_REGIMES),
  serviceCode: z.string().trim().max(20).default(""),
  issRate: z.coerce.number().min(0).max(100).default(0),
  city: z.string().trim().max(80).default(""),
  state: z
    .string()
    .trim()
    .length(2, "Use a sigla da UF")
    .transform((v) => v.toUpperCase()),
});

const optionalText = (max: number) => z.string().trim().max(max).nullish();

export const issueInvoiceSchema = z.object({
  appointmentId: z.string().uuid().nullish(),
  customerName: z.string().trim().min(1, "Informe o nome do cliente").max(200),
  /** Vazio/nulo = consumidor final. */
  customerDocument: z
    .string()
    .nullish()
    .transform((v) => onlyDigits(v ?? ""))
    .refine((v) => v.length === 0 || v.length === 11 || v.length === 14, "CPF ou CNPJ inválido")
    .transform((v) => (v ? v : null)),
  customerEmail: optionalText(200)
    .refine((v) => !v || z.string().email().safeParse(v).success, "E-mail inválido")
    .transform((v) => (v ? v : null)),
  items: z
    .array(
      z.object({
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
