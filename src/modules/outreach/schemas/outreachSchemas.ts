import { z } from "zod";

const uuid = z.string().uuid();

export const outreachIdParamsSchema = z.object({ id: uuid }).strict();

export const outreachPaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  /** Aba de um número próprio. */
  channel: z.string().regex(/^cat-[a-z0-9]{1,20}$/).optional(),
});

export const outreachProvisionBodySchema = z
  .object({
    /** Número do chip de divulgação (com DDI). Se enviado, usa código de pareamento em vez de QR. */
    phoneNumber: z
      .string()
      .trim()
      .regex(/^\+?\d[\d\s().-]{9,20}$/, "Telefone inválido")
      .optional(),
    replacePending: z.boolean().optional(),
  })
  .strict()
  .default({});

export const outreachImportLeadsBodySchema = z
  .object({
    source: z.string().trim().max(120).optional(),
    category: z.string().regex(/^(global|cat-[a-z0-9]{1,20})$/).optional(),
    leads: z
      .array(
        z.object({
          phone: z.string().trim().min(8).max(30),
          name: z.string().trim().max(160).optional().nullable(),
        })
      )
      .max(2_000)
      .optional(),
    /** Alternativa: texto colado/CSV, uma linha por lead ("Nome;telefone"). */
    text: z.string().max(400_000).optional(),
  })
  .strict()
  .refine((body) => (body.leads?.length ?? 0) > 0 || (body.text?.trim().length ?? 0) > 0, {
    message: "Envie `leads` ou `text`",
  });

export const outreachListLeadsQuerySchema = outreachPaginationQuerySchema.extend({
  status: z.enum(["NEW", "SENT", "REPLIED", "OPTED_OUT", "INVALID"]).optional(),
  search: z.string().trim().max(80).optional(),
  level: z.coerce.number().int().min(0).max(3).optional(),
});

export const outreachCampaignBodySchema = z
  .object({
    category: z.string().regex(/^(global|cat-[a-z0-9]{1,20})$/).optional(),
    name: z.string().trim().min(3).max(160),
    /** Aceita {{nome}} e variações {olá|oi|e aí}. O rodapé de descadastro é anexado sozinho. */
    message: z.string().trim().min(20).max(1_000),
    imageUrl: z.string().trim().url().startsWith("https://").max(2_000).optional().nullable(),
  })
  .strict();

export const outreachPreviewBodySchema = z
  .object({
    message: z.string().trim().min(1).max(1_000),
    name: z.string().trim().max(160).optional(),
  })
  .strict();

export const outreachStartBodySchema = z
  .object({
    /** Quantos leads NEW entram na campanha (padrão: todos os elegíveis, até 5.000). */
    limit: z.coerce.number().int().min(1).max(5_000).optional(),
    /** Ou escolha leads específicos. */
    leadIds: z.array(uuid).min(1).max(5_000).optional(),
  })
  .strict()
  .default({});

export const outreachPauseBodySchema = z
  .object({ reason: z.string().trim().max(500).optional() })
  .strict()
  .default({});

export const outreachRecipientsQuerySchema = outreachPaginationQuerySchema.extend({
  status: z.enum(["PENDING", "SENDING", "SENT", "FAILED", "SKIPPED"]).optional(),
});

export type OutreachImportLeadsBody = z.infer<typeof outreachImportLeadsBodySchema>;
export type OutreachCampaignBody = z.infer<typeof outreachCampaignBodySchema>;
export type OutreachStartBody = z.infer<typeof outreachStartBodySchema>;
