/**
 * DesignSpec/DesignOverrides — contrato versionado do gerador de designs.
 * Layout = código tipado, design = JSON (este
 * arquivo), pele = dados do segmento. `key`+`version` imutáveis (R2);
 * overrides `.strict()` ≤8 KB; `slots` só viram placeholder (§1.3).
 */
import { z } from "zod";

export const DESIGN_FORMAT_DIMS = {
  square: { w: 1080, h: 1080 },
  portrait: { w: 1080, h: 1350 },
  story: { w: 1080, h: 1920 },
} as const;
export type DesignFormat = keyof typeof DESIGN_FORMAT_DIMS;

export const DESIGN_SEGMENTS = [
  "BARBERSHOP",
  "HAIR_SALON",
  "BEAUTY_STUDIO",
  "NAIL_STUDIO",
  "LASH_BROW_STUDIO",
  "AESTHETICS",
  "SPA",
  "PETSHOP",
  "MAKEUP_STUDIO",
  "PHYSIOTHERAPY",
  "NUTRITION",
  "PSYCHOTHERAPY",
  "VETERINARY",
  "CAR_WASH",
  "AUTO_REPAIR",
  "PHOTO_STUDIO",
  "TATTOO_PIERCING",
  "COACHING",
  "PRIVATE_CLASSES",
  "TECH_SUPPORT",
  "HOME_SERVICES",
  "LAW_FIRM",
  "OTHER",
] as const;
export type DesignSegment = (typeof DESIGN_SEGMENTS)[number];

export const designSegmentSchema = z.enum(DESIGN_SEGMENTS); // espelho do enum Prisma

export const FONT_PAIR_KEYS = [
  "montserrat-inter",
  "playfair-poppins",
  "bebas-oswald",
  "dmserif-poppins",
  // Fase 2 (Anton + Barlow Condensed)
  "anton-barlow",
  "playfair-barlow",
] as const;
export type FontPairKey = (typeof FONT_PAIR_KEYS)[number];
export const fontPairSchema = z.enum(FONT_PAIR_KEYS);

export const designVariantSchema = z // eixos de variação independentes
  .object({
    paletteId: z.string().regex(/^[a-z0-9-]{2,32}$/),
    fontPair: fontPairSchema,
    motif: z.enum(["none", "lines", "dots", "diagonal", "frame", "texture", "grid"]),
    /** `optional`: a família aceita foto do dono, mas segue procedural sem ela. */
    photoTreatment: z.enum(["full", "cutout", "circle", "duotone", "none", "optional"]),
    density: z.enum(["airy", "full"]),
  })
  .strict();
export type DesignVariant = z.infer<typeof designVariantSchema>;

export const designEditableSchema = z
  .object({
    /** Máx. de caracteres que o dono digita. */
    maxChars: z.number().int().min(1).max(500).optional(),
    /** Escala aplicável (nível 2). */
    minScale: z.number().min(0.5).max(1.5).optional(),
    maxScale: z.number().min(0.5).max(2.5).optional(),
    /** Pode ser ocultado pelo dono. */
    canHide: z.boolean().optional(),
    /** Pode ser movido (nudge) — base do arrastar. */
    canMove: z.boolean().optional(),
  })
  .strict();
export type DesignEditable = z.infer<typeof designEditableSchema>;

/** Blocos comerciais que uma família pode exibir quando o dado existe. */
export const DESIGN_COMMERCIAL_BLOCKS = [
  "promo",
  "price",
  "services",
  "validity",
  "loyalty",
  "before-after",
] as const;
export type DesignCommercialBlock = (typeof DESIGN_COMMERCIAL_BLOCKS)[number];

/** Blocos de conteúdo que uma família pode apresentar. */
export const DESIGN_CONTENT_BLOCKS = [
  "logo",
  "businessName",
  "headline",
  "tagline",
  "cta",
  "contacts",
  "services",
  "promo",
  "validity",
  "qr",
] as const;
export type DesignContentBlock = (typeof DESIGN_CONTENT_BLOCKS)[number];

const slotKeySchema = z.string().regex(/^[a-z][a-zA-Z0-9-]{0,32}$/);

export const designSpecSchema = z
  .object({
    key: z.string().regex(/^[a-z0-9-]{3,64}$/),
    version: z.number().int().min(1).max(9999),
    layoutId: z.string().regex(/^[a-z0-9-]{2,64}$/),
    segments: z.array(designSegmentSchema).min(1),
    variant: designVariantSchema,
    /** Sugestão por elemento (placeholder; não renderiza). */
    slots: z.record(slotKeySchema, z.string().max(160)).optional(),
    /** O que o dono edita, por id estável. */
    editable: z.record(z.string().min(1).max(64), designEditableSchema),
    /** `draft` fora do catálogo público (R4). */
    status: z.enum(["active", "draft"]),
    /**
     * Peça com bloco promocional/preço (selo, lista com valores, vale-presente).
     * Gate R1: segmentos com `advertisingRestricted` nunca recebem estas
     * entradas — o catálogo não as oferece (a flag é do DESIGN, não do dado).
     */
    promotional: z.boolean().optional(),
    /** Capacidade comercial da família — usada pelo gate do segmento. */
    commercialBlocks: z.array(z.enum(DESIGN_COMMERCIAL_BLOCKS)).max(6).optional(),
    /**
     * Capacidade declarativa da família. O campo é opcional para preservar
     * byte a byte as 230 entradas legadas; as famílias novas o declaram.
     */
    capabilities: z
      .object({
        formats: z
          .array(z.enum(["square", "portrait", "story"]))
          .length(3)
          .refine(
            (formats) => new Set(formats).size === 3,
            "formats deve conter square, portrait e story exatamente uma vez",
          ),
        requiredBlocks: z.array(z.enum(DESIGN_CONTENT_BLOCKS)).max(10),
        optionalBlocks: z.array(z.enum(DESIGN_CONTENT_BLOCKS)).max(10),
        photo: z.enum(["none", "optional", "required"]),
        serviceCapacity: z
          .object({ min: z.number().int().min(0).max(8), max: z.number().int().min(1).max(8) })
          .strict(),
        promotion: z.boolean(),
        qr: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const issue = (path: string[], message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    if (Object.keys(value.slots ?? {}).length > 40) issue(["slots"], "Máximo de 40 slots");
    if (Object.keys(value.editable).length > 64) issue(["editable"], "Máximo de 64 elementos editáveis");
    if (
      value.capabilities &&
      value.capabilities.serviceCapacity.min > value.capabilities.serviceCapacity.max
    ) {
      issue(["capabilities", "serviceCapacity"], "Capacidade mínima maior que a máxima");
    }
  });
/** Entrada do catálogo — versão imutável. */
export type DesignSpec = z.infer<typeof designSpecSchema>;

/** Overrides do dono: teto de 8 KB (storage irrisório). */
export const DESIGN_OVERRIDES_MAX_BYTES = 8 * 1024;

const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "hex #RRGGBB");
const nudgeSchema = z
  .object({ dx: z.number().min(-600).max(600), dy: z.number().min(-600).max(600), scale: z.number().min(0.5).max(2) })
  .strict();

/**
 * Estilo rico por tokens. É estrito em todos os níveis: não existe CSS,
 * SVG, posição ou camada livre. A fonte continua no `fontPair` legado.
 */
export const designStyleSchema = z
  .object({
    /** Perfil cromático do segmento (claro, escuro ou vibrante). */
    palette: z.enum(["light", "dark", "vibrant"]).optional(),
    background: z
      .object({
        pattern: z.enum(["none", "dots", "lines", "grid", "waves"]).optional(),
        texture: z.enum(["none", "grain", "paper", "halftone"]).optional(),
        intensity: z.number().min(0).max(100).optional(),
      })
      .strict()
      .optional(),
    frame: z.enum(["none", "line", "double", "corners"]).optional(),
    badge: z.enum(["pill", "rect", "circle", "ribbon"]).optional(),
    textEffect: z.enum(["none", "shadow", "soft-shadow", "outline"]).optional(),
    radius: z.number().int().min(0).max(48).optional(),
    spacing: z.number().min(0.8).max(1.3).optional(),
  })
  .strict();
export type DesignStyle = z.infer<typeof designStyleSchema>;

const designOverridesObjectSchema = z.object({
    /** Cores livres com guarda de contraste. */
    colors: z
      .object({ bg: hexColor.optional(), panel: hexColor.optional(), accent: hexColor.optional(), text: hexColor.optional() })
      .strict()
      .optional(),
    fontPair: fontPairSchema.optional(),
    /** Escala global de texto. */
    textScale: z.number().min(0.6).max(1.6).optional(),
    align: z.enum(["left", "center", "right"]).optional(),
    /** Ocultar bloco por id. */
    visible: z.record(z.string().min(1).max(64), z.boolean()).optional(),
    background: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("color"), color: hexColor }).strict(),
        z
          .object({
            kind: z.literal("gradient"),
            stops: z.array(z.object({ color: hexColor, at: z.number().min(0).max(1) }).strict()).min(2).max(3),
            angle: z.number().min(0).max(360).optional(),
          })
          .strict(),
        z
          .object({
            kind: z.literal("photo"),
            url: z.string().min(1).max(2048),
            focal: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict().optional(),
            overlay: z.number().min(0).max(80).optional(), // scrim 0–80%
          })
          .strict(),
      ])
      .optional(),
    logo: z
      .object({ src: z.string().max(10_000).nullable().optional(), shape: z.enum(["round", "square", "none"]).optional() })
      .strict()
      .optional(),
    contacts: z
      .object({ whatsapp: z.string().max(20).nullable().optional(), instagram: z.string().max(40).nullable().optional(), address: z.string().max(120).nullable().optional() })
      .strict()
      .optional(),
    /** QR (Fase 1 valida/grava; render na Fase 2). */
    qr: z
      .object({ data: z.string().min(1).max(300), enabled: z.boolean().optional() })
      .strict()
      .optional(),
    /** Posição/escala por elemento (Nível 2). */
    nudge: z.record(z.string().min(1).max(64), nudgeSchema).optional(),
    /** Personalização procedural limitada a tokens. */
    style: designStyleSchema.optional(),
});

function validateDesignOverridesSize(
  value: z.infer<typeof designOverridesObjectSchema>,
  ctx: z.RefinementCtx,
): void {
  const bytes = new TextEncoder().encode(JSON.stringify(value)).length;
  if (bytes > DESIGN_OVERRIDES_MAX_BYTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [],
      message: `Overrides acima de ${DESIGN_OVERRIDES_MAX_BYTES} bytes (recebido: ${bytes})`,
    });
  }
}

/** Contrato interno do renderer; inclui o estilo procedural ainda em gate. */
export const designOverridesSchema = designOverridesObjectSchema
  .strict()
  .superRefine(validateDesignOverridesSize);

/**
 * Contrato público HTTP atual. `style` fica fora até a aprovação visual do
 * lote; os overrides legados permanecem idênticos.
 */
export const publicDesignOverridesSchema = designOverridesObjectSchema
  .omit({ style: true })
  .strict()
  .superRefine(validateDesignOverridesSize);

export type DesignOverrides = z.infer<typeof designOverridesSchema>;

/**
 * Promoção do dono (Fase 2). `promoLabel`/`promoUnit` são textos do dono
 * e valem para qualquer tipo — o bloco nunca inventa valor: `percent` exige
 * `percent`, `money` exige `amount`, `from-to` exige `from`+`to`, e
 * `free`/`custom` exigem `promoLabel`.
 */
export const designPromoSchema = z
  .object({
    kind: z.enum(["percent", "money", "from-to", "free", "custom"]),
    /** Desconto percentual (1–99). */
    percent: z.number().min(1).max(99).optional(),
    /** Valor em reais (money). */
    amount: z.number().min(0).max(1_000_000).optional(),
    /** "de" (from-to). */
    from: z.number().min(0).max(1_000_000).optional(),
    /** "por" (from-to). */
    to: z.number().min(0).max(1_000_000).optional(),
    /** Rótulo do dono (ex.: "de desconto", "Cortesia"). Nunca é preenchido pelo render. */
    promoLabel: z.string().max(40).optional(),
    /** Complemento do dono (ex.: "na 2ª sessão", "para novos clientes"). */
    promoUnit: z.string().max(40).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    if (value.kind === "percent" && value.percent === undefined) issue(["percent"], "percent obrigatório para o tipo percent");
    if (value.kind === "money" && value.amount === undefined) issue(["amount"], "amount obrigatório para o tipo money");
    if (value.kind === "from-to" && (value.from === undefined || value.to === undefined)) {
      issue(["from"], "from/to obrigatórios para o tipo from-to");
    }
    if (value.kind === "free" && !value.promoLabel?.trim()) {
      issue(["promoLabel"], "promoLabel obrigatório para o tipo free");
    }
    if (value.kind === "custom" && !value.promoLabel?.trim()) {
      issue(["promoLabel"], "promoLabel obrigatório para o tipo custom");
    }
  });
export type DesignPromo = z.infer<typeof designPromoSchema>;

export const designDataSchema = z
  .object({
    businessName: z.string().max(120).optional(),
    headline: z.string().max(200).optional(),
    /** Destaque dentro da chamada. */
    highlight: z.string().max(60).optional(),
    tagline: z.string().max(160).optional(),
    cta: z.string().max(60).optional(),
    whatsapp: z.string().max(20).nullable().optional(),
    instagram: z.string().max(40).nullable().optional(),
    address: z.string().max(120).nullable().optional(),
    /** Foto (upload do salão). */
    photoUrl: z.string().max(2048).nullable().optional(),
    logoUrl: z.string().max(10_000).nullable().optional(),
    focal: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict().optional(),
    /** Serviços do editor (layout #3, Fase 2). */
    services: z
      .array(
        z
          .object({ name: z.string().max(80), price: z.number().min(0).max(1_000_000).nullable().optional(), icon: z.string().max(32).optional() })
          .strict()
      )
      .max(8)
      .optional(),
    /**
     * Promoção do dono (Fase 2 — bloco `promo-badge`). Só renderiza quando
     * presente; o gate do segmento (`advertisingRestricted`) a remove no
     * servidor antes do resolve — o catálogo também não oferece o bloco.
     */
    promo: designPromoSchema.optional(),
    /** Validade da oferta (Fase 2 — bloco `valid-until`), texto livre ≤40. */
    validUntil: z.string().max(40).optional(),
  })
  .strict();
/** Só o que o dono preencheu (regra de ouro §1.3). */
export type DesignData = z.infer<typeof designDataSchema>;

/**
 * Forma de RENDER: o que o motor recebe DEPOIS do servidor preencher os
 * defaults do salão e injetar as imagens baixadas como `data:` URI.
 *
 * O contrato de ENTRADA continua a ser `designDataSchema` (teto de 10.000 em
 * `logoUrl`, 2.048 em `photoUrl`, 120 em `businessName`): todo payload do
 * cliente passa por ele nas rotas — `designPreviewBodySchema`,
 * `createPostSchema`, `updatePostSchema` — ANTES de virar dados de render.
 * Revalidar o objeto montado com os limites do cliente aplicaria o teto ao
 * valor gerado pelo SERVIDOR:
 *
 * - `logoUrl`/`photoUrl` viram `data:image/png;base64,…` após o download
 *   (uma logo de 67 KB viram ~90 mil caracteres) → 400 em
 *   `POST /posts/designs/preview` para qualquer salão com logo;
 * - `businessName` recebe `barbershops.name`, coluna de até 200.
 *
 * Nada aqui afrouxa a validação de entrada: só os campos injetados pelo
 * servidor perdem o teto, e as chaves desconhecidas continuam erro (`.strict()`
 * é preservado pelo `extend`).
 */
export const designRenderDataSchema = designDataSchema.extend({
  businessName: z.string().optional(),
  photoUrl: z.string().nullable().optional(),
  logoUrl: z.string().nullable().optional(),
});
/** Objeto de renderização (aceita `data:` URI do servidor). */
export type DesignRenderData = z.infer<typeof designRenderDataSchema>;

/** Formatos → chaves do Prisma PostFormat. */
export const DESIGN_FORMAT_TO_PRISMA = {
  square: "SQUARE",
  portrait: "PORTRAIT",
  story: "STORY",
} as const;
