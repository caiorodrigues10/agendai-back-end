import { z } from "zod";

/**
 * Schemas de preço (preview/cotação).
 *
 * O cliente envia **apenas ids** — o preço é sempre calculado no servidor.
 */

/** Item do carrinho: serviço avulso ou combo. */
export const pricingItemSchema = z.object({
  kind: z.enum(["SERVICE", "COMBO"]),
  refId: z.string().uuid(),
  quantity: z.number().int().min(1).max(20).optional(),
});

export const pricingPreviewSchema = z.object({
  items: z.array(pricingItemSchema).min(1, "Escolha ao menos um item"),
  /** Data civil do atendimento (YYYY-MM-DD). */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida"),
  /** Horário do atendimento (HH:MM). */
  time: z.string().regex(/^\d{2}:\d{2}$/, "Horário inválido"),
  staffId: z.string().uuid().optional().nullable(),
  couponCode: z.string().max(30).optional().nullable(),
});

export const couponValidationSchema = z.object({
  code: z.string().min(1, "Informe o cupom").max(30),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
});
