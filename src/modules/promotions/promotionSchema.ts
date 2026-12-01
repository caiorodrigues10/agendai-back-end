import { z } from "zod";

/**
 * Schemas da "Promoção" (cupom com ou sem código).
 *
 * O storage é a tabela `vouchers` (modelo `Voucher` do legado, **estendido** —
 * não existe uma segunda tabela de cupons no produto). O legado continua
 * funcionando: `state` nulo = comportamento antigo (derivado de `isActive`).
 */

export const promotionScopeSchema = z.enum(["SERVICES", "CATEGORIES", "COMBOS", "ALL"]);
export const promotionStateSchema = z.enum(["DRAFT", "ACTIVE", "PAUSED"]);
export const promotionTypeSchema = z.enum(["PERCENT", "FIXED"]);
export const promotionChannelSchema = z.enum(["PUBLIC", "OWNER"]);

/** Estado exibido na listagem (inclui os derivados por data/limite). */
export const promotionStatusSchema = z.enum([
  "DRAFT",
  "ACTIVE",
  "PAUSED",
  "EXPIRED",
  "EXHAUSTED",
]);

const timeWindow = z
  .object({
    startMinutes: z.number().int().min(0).max(1439).optional().nullable(),
    endMinutes: z.number().int().min(0).max(1439).optional().nullable(),
  })
  .refine(
    (value) =>
      (value.startMinutes === undefined || value.startMinutes === null) &&
      (value.endMinutes === undefined || value.endMinutes === null)
        ? true
        : true,
    { message: "Janela de horário inválida" }
  );

export const createPromotionSchema = z
  .object({
    name: z.string().min(1, "Informe o nome da promoção").max(100),
    description: z.string().max(500).optional().nullable(),
    /** Código do cupom (opcional): sem código, a promoção é automática. */
    code: z
      .string()
      .min(3, "O cupom precisa de pelo menos 3 caracteres")
      .max(30)
      .transform((value) => value.trim().toUpperCase())
      .optional()
      .nullable(),
    type: promotionTypeSchema,
    /** Percentual (PERCENT) ou valor em reais (FIXED). */
    value: z.number().min(0, "Informe um valor maior ou igual a zero"),
    scope: promotionScopeSchema.default("ALL"),
    targetIds: z.array(z.string().uuid()).default([]),
    stackable: z.boolean().default(false),
    state: promotionStateSchema.default("DRAFT"),
    startAt: z.string().datetime("Data de início inválida"),
    endAt: z.string().datetime("Data de fim inválida"),
    weekdays: z.array(z.number().int().min(0).max(6)).default([]),
    startMinutes: z.number().int().min(0).max(1439).optional().nullable(),
    endMinutes: z.number().int().min(0).max(1439).optional().nullable(),
    firstAppointmentOnly: z.boolean().default(false),
    professionalIds: z.array(z.string().uuid()).default([]),
    channels: z.array(promotionChannelSchema).default([]),
    maxUses: z.number().int().min(1).optional().nullable(),
    perClientLimit: z.number().int().min(0).optional().nullable(),
    minPurchase: z.number().min(0).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (new Date(data.startAt).getTime() >= new Date(data.endAt).getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endAt"],
        message: "A data final precisa ser depois da inicial",
      });
    }
    if (data.type === "PERCENT" && data.value > 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value"],
        message: "O desconto percentual não pode passar de 100%",
      });
    }
    if (data.scope !== "ALL" && data.targetIds.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetIds"],
        message: "Escolha al menos um alvo para a promoção",
      });
    }
  });

export const updatePromotionSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(500).optional().nullable(),
    code: z
      .string()
      .min(3)
      .max(30)
      .transform((value) => value.trim().toUpperCase())
      .optional()
      .nullable(),
    type: promotionTypeSchema.optional(),
    value: z.number().min(0).optional(),
    scope: promotionScopeSchema.optional(),
    targetIds: z.array(z.string().uuid()).optional(),
    stackable: z.boolean().optional(),
    state: promotionStateSchema.optional(),
    startAt: z.string().datetime().optional(),
    endAt: z.string().datetime().optional(),
    weekdays: z.array(z.number().int().min(0).max(6)).optional(),
    startMinutes: z.number().int().min(0).max(1439).optional().nullable(),
    endMinutes: z.number().int().min(0).max(1439).optional().nullable(),
    firstAppointmentOnly: z.boolean().optional(),
    professionalIds: z.array(z.string().uuid()).optional(),
    channels: z.array(promotionChannelSchema).optional(),
    maxUses: z.number().int().min(1).optional().nullable(),
    perClientLimit: z.number().int().min(0).optional().nullable(),
    minPurchase: z.number().min(0).optional().nullable(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: "Nada para atualizar" });

export const listPromotionsQuerySchema = z.object({
  status: promotionStatusSchema.optional(),
  search: z.string().max(100).optional(),
  scope: promotionScopeSchema.optional(),
  includeDeleted: z.coerce.boolean().optional(),
});

export const promoIdParamsSchema = z.object({
  barbershopId: z.string().uuid(),
  id: z.string().uuid(),
});

/** Itens do carrinho no preview/cotação (apenas ids — preço é do servidor). */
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
