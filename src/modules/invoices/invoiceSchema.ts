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
  reason: z.string().trim().min(15, "Informe o motivo (mín. 15 caracteres)").max(500),
});

export const resendInvoiceSchema = z.object({
  channel: z.enum(["EMAIL", "WHATSAPP"]),
});

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}/, "Data inválida (use AAAA-MM-DD)")
  .refine((v) => !Number.isNaN(Date.parse(v.slice(0, 10))), "Data inválida");

export const listInvoicesQuerySchema = z.object({
  status: z.enum(FRONT_STATUSES).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type FiscalSettingsInput = z.infer<typeof fiscalSettingsSchema>;
export type IssueInvoiceInput = z.infer<typeof issueInvoiceSchema>;
export type ListInvoicesQuery = z.infer<typeof listInvoicesQuerySchema>;
