import { z } from "zod";

const onlyDigits = (v: string) => v.replace(/\D/g, "");

export const fiscalSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  provider: z.enum(["SIMULATED", "NOTAAS"]).default("SIMULATED"),
  environment: z.enum(["HOMOLOGATION", "PRODUCTION"]).default("HOMOLOGATION"),
  cnpj: z
    .string()
    .transform(onlyDigits)
    .refine((v) => v.length === 14, "CNPJ deve ter 14 dígitos"),
  legalName: z.string().max(200).optional().nullable(),
  municipalRegistration: z.string().max(30).optional().nullable(),
  serviceCode: z.string().max(20).optional().nullable(),
  issRate: z.coerce.number().min(0).max(100).default(0),
});

export const issueInvoiceSchema = z.object({
  appointmentId: z.string().uuid().optional().nullable(),
  recipientName: z.string().trim().min(1).max(200),
  recipientDoc: z
    .string()
    .transform(onlyDigits)
    .refine((v) => v.length === 11 || v.length === 14, "CPF ou CNPJ inválido"),
  recipientEmail: z.string().email().max(200).optional().nullable(),
  description: z.string().trim().min(1).max(1000),
  serviceValue: z.coerce.number().positive().max(99_999_999),
  idempotencyKey: z.string().min(8).max(100).optional(),
});

export const cancelInvoiceSchema = z.object({
  reason: z.string().trim().min(15, "Informe o motivo (mín. 15 caracteres)").max(500),
});

export const listInvoicesQuerySchema = z.object({
  status: z.enum(["PENDING", "PROCESSING", "AUTHORIZED", "REJECTED", "CANCELED", "ERROR"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type FiscalSettingsInput = z.infer<typeof fiscalSettingsSchema>;
export type IssueInvoiceInput = z.infer<typeof issueInvoiceSchema>;
export type ListInvoicesQuery = z.infer<typeof listInvoicesQuerySchema>;
