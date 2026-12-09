import { z } from "zod";

// ─── Variations ───────────────────────────────────────────────────

export const createVariationSchema = z.object({
  serviceId: z.string().uuid(),
  name: z.string().min(1).max(100),
  price: z.number().min(0),
  avgTimeMinutes: z.number().int().min(1),
  isPublic: z.boolean().default(true),
  sortOrder: z.number().int().min(0).default(0),
});

export const updateVariationSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  price: z.number().min(0).optional(),
  avgTimeMinutes: z.number().int().min(1).optional(),
  isPublic: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
});

// ─── Addons ───────────────────────────────────────────────────────

export const createAddonSchema = z.object({
  serviceId: z.string().uuid(),
  name: z.string().min(1).max(100),
  price: z.number().min(0),
  avgTimeMinutes: z.number().int().min(0).default(0),
  isPublic: z.boolean().default(true),
  sortOrder: z.number().int().min(0).default(0),
});

export const updateAddonSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  price: z.number().min(0).optional(),
  avgTimeMinutes: z.number().int().min(0).optional(),
  isPublic: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
});

// ─── Combos ───────────────────────────────────────────────────────

// ─── Combos ──────────────────────────────────────────────────────────────
//
// O cliente envia **apenas ids**: os preços (`originalPrice`/`discountedPrice`
// de cada item) são calculados no servidor a partir do catálogo.

/**
 * Item de combo — o cliente envia **apenas ids**.
 *
 * `originalPrice`/`discountedPrice` são **calculados no servidor** (preço de
 * tabela do serviço e parcela do preço do combo, rateada proporcionalmente).
 */
export const comboItemSchema = z.object({
  serviceId: z.string().uuid(),
  variationId: z.string().uuid().optional().nullable(),
  sortOrder: z.number().int().min(0).default(0),
});

export const createComboSchema = z.object({
  barbershopId: z.string().uuid(),
  name: z.string().min(1).max(100),
  description: z.string().max(5000).optional().nullable(),
  /** Preço fixo do combo (usado quando `discountPercent` é nulo). */
  comboPrice: z.number().min(0),
  /** Desconto percentual sobre a soma dos serviços (nulo = preço fixo). */
  discountPercent: z.number().min(0).max(100).optional().nullable(),
  /** Validade do combo (opcional). */
  validFrom: z.string().datetime().optional().nullable(),
  validUntil: z.string().datetime().optional().nullable(),
  /** Duração em minutos (nulo = soma das durações dos serviços). */
  durationMinutes: z.number().int().min(0).optional().nullable(),
  /** Profissionais elegíveis (vazio = todos que fazem todos os serviços). */
  eligibleProfessionalIds: z.array(z.string().uuid()).default([]),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).default(0),
  items: z.array(comboItemSchema).min(2, "O combo precisa de pelo menos 2 serviços"),
});

export const updateComboSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(5000).optional().nullable(),
  comboPrice: z.number().min(0).optional(),
  discountPercent: z.number().min(0).max(100).optional().nullable(),
  validFrom: z.string().datetime().optional().nullable(),
  validUntil: z.string().datetime().optional().nullable(),
  durationMinutes: z.number().int().min(0).optional().nullable(),
  eligibleProfessionalIds: z.array(z.string().uuid()).optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
  /**
   * Serviços do combo (substitui a lista atual, com os preços recalculados
   * no servidor). **Opcional**: um PATCH sem `items` — ex.: ativar/desativar
   * ou renomear — não mexe nos itens.
   */
  items: z.array(comboItemSchema).min(2, "O combo precisa de pelo menos 2 serviços").optional(),
});

export const updateComboItemSchema = z.object({
  sortOrder: z.number().int().min(0).optional(),
});

export const catalogListQuerySchema = z.object({
  barbershopId: z.string().uuid().optional(),
  serviceId: z.string().uuid().optional(),
  isPublic: z.coerce.boolean().optional(),
});
