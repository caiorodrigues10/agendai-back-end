import {
  FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import { authenticate } from "../middlewares/authenticate";
import { authorize } from "../middlewares/authorize";
import { checkSubscription } from "../middlewares/checkSubscription";
import { setRlsContext } from "../middlewares/setRlsContext";
import { postsDisabledGuard } from "../middlewares/postsFeatureFlag";
import { PostsController } from "@/modules/posts/controllers/PostsController";
import { PostMediaController } from "@/modules/posts/controllers/PostMediaController";
import { DesignSourcesController } from "@/modules/posts/controllers/DesignSourcesController";
import { legacyPostField } from "@/modules/posts/schemas/postsSchemas";

const focalJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["x", "y"],
  properties: {
    x: { type: "number", minimum: 0, maximum: 1 },
    y: { type: "number", minimum: 0, maximum: 1 },
  },
} as const;

/**
 * Campos possíveis em qualquer variante de promoção.
 *
 * O AJV do Fastify remove propriedades adicionais ao avaliar um `oneOf`. Se
 * cada variante declarar apenas o próprio campo numérico, `percent` é apagado
 * ao testar as outras variantes. Declarar o conjunto comum em todas mantém o
 * payload intacto; `kind` e o campo obrigatório da variante continuam
 * discriminando exatamente uma opção.
 */
const promoValueJsonProperties = {
  percent: { type: "number", minimum: 1, maximum: 99 },
  amount: { type: "number", minimum: 0, maximum: 1_000_000 },
  from: { type: "number", minimum: 0, maximum: 1_000_000 },
  to: { type: "number", minimum: 0, maximum: 1_000_000 },
  promoLabel: { type: "string", maxLength: 40 },
  promoUnit: { type: "string", maxLength: 40 },
} as const;

type PromoJsonKind = "percent" | "money" | "from-to" | "free" | "custom";

function promoJsonVariant(kind: PromoJsonKind, requiredValues: readonly string[]) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["kind", ...requiredValues],
    properties: {
      kind: { type: "string", const: kind },
      ...promoValueJsonProperties,
      ...(kind === "free" || kind === "custom"
        ? { promoLabel: { type: "string", minLength: 1, maxLength: 40 } }
        : {}),
    },
  } as const;
}

const promoJsonSchema = {
  oneOf: [
    promoJsonVariant("percent", ["percent"]),
    promoJsonVariant("money", ["amount"]),
    promoJsonVariant("from-to", ["from", "to"]),
    promoJsonVariant("free", ["promoLabel"]),
    promoJsonVariant("custom", ["promoLabel"]),
  ],
} as const;

const designDataJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    businessName: { type: "string", maxLength: 120 },
    headline: { type: "string", maxLength: 200 },
    highlight: { type: "string", maxLength: 60 },
    tagline: { type: "string", maxLength: 160 },
    cta: { type: "string", maxLength: 60 },
    whatsapp: { type: "string", maxLength: 20, nullable: true },
    instagram: { type: "string", maxLength: 40, nullable: true },
    address: { type: "string", maxLength: 120, nullable: true },
    photoUrl: { type: "string", maxLength: 2048, nullable: true },
    logoUrl: { type: "string", maxLength: 10_000, nullable: true },
    focal: focalJsonSchema,
    services: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name"],
        properties: {
          name: { type: "string", maxLength: 80 },
          price: { type: "number", minimum: 0, maximum: 1_000_000, nullable: true },
          icon: { type: "string", maxLength: 32 },
        },
      },
    },
    promo: promoJsonSchema,
    validUntil: { type: "string", maxLength: 40 },
  },
} as const;

const nudgeJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["dx", "dy", "scale"],
  properties: {
    dx: { type: "number", minimum: -600, maximum: 600 },
    dy: { type: "number", minimum: -600, maximum: 600 },
    scale: { type: "number", minimum: 0.5, maximum: 2 },
  },
} as const;

/**
 * Campos de qualquer variante de `background`.
 *
 * Mesmo risco do `promoJsonSchema`: o AJV do Fastify apara propriedades
 * adicionais ao avaliar um `oneOf` + `additionalProperties:false`, então uma
 * entrada malformada (ex.: `stops` num fundo `color`) era reduzida em
 * silêncio para 200 em vez de chegar intacta ao Zod estrito e virar 400.
 * Declarar o conjunto comum em todas as variantes preserva o payload;
 * `required` por tipo continua discriminando exatamente uma opção.
 */
const backgroundValueJsonProperties = {
  color: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" },
  stops: {
    type: "array",
    minItems: 2,
    maxItems: 3,
    items: {
      type: "object",
      additionalProperties: false,
      required: ["color", "at"],
      properties: {
        color: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" },
        at: { type: "number", minimum: 0, maximum: 1 },
      },
    },
  },
  angle: { type: "number", minimum: 0, maximum: 360 },
  url: { type: "string", minLength: 1, maxLength: 2048 },
  focal: focalJsonSchema,
  overlay: { type: "number", minimum: 0, maximum: 80 },
} as const;

function backgroundJsonVariant(kind: "color" | "gradient" | "photo", requiredValues: readonly string[]) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["kind", ...requiredValues],
    properties: {
      kind: { type: "string", const: kind },
      ...backgroundValueJsonProperties,
    },
  } as const;
}

const backgroundJsonSchema = {
  oneOf: [
    backgroundJsonVariant("color", ["color"]),
    backgroundJsonVariant("gradient", ["stops"]),
    backgroundJsonVariant("photo", ["url"]),
  ],
} as const;

const designOverridesJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    colors: {
      type: "object",
      additionalProperties: false,
      properties: {
        bg: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" },
        panel: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" },
        accent: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" },
        text: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" },
      },
    },
    fontPair: {
      type: "string",
      enum: [
        "montserrat-inter",
        "playfair-poppins",
        "bebas-oswald",
        "dmserif-poppins",
        "anton-barlow",
        "playfair-barlow",
      ],
    },
    textScale: { type: "number", minimum: 0.6, maximum: 1.6 },
    align: { type: "string", enum: ["left", "center", "right"] },
    visible: {
      type: "object",
      additionalProperties: { type: "boolean" },
    },
    background: backgroundJsonSchema,
    logo: {
      type: "object",
      additionalProperties: false,
      properties: {
        src: { type: "string", maxLength: 10_000, nullable: true },
        shape: { type: "string", enum: ["round", "square", "none"] },
      },
    },
    contacts: {
      type: "object",
      additionalProperties: false,
      properties: {
        whatsapp: { type: "string", maxLength: 20, nullable: true },
        instagram: { type: "string", maxLength: 40, nullable: true },
        address: { type: "string", maxLength: 120, nullable: true },
      },
    },
    qr: {
      type: "object",
      additionalProperties: false,
      required: ["data"],
      properties: {
        data: { type: "string", minLength: 1, maxLength: 300 },
        enabled: { type: "boolean" },
      },
    },
    nudge: {
      type: "object",
      additionalProperties: nudgeJsonSchema,
    },
  },
} as const;

/**
 * `designOverrides.style` é interno até o gate visual. Este hook roda no
 * `preValidation`, antes de o AJV remover propriedades adicionais, e falha
 * sem alterar o OpenAPI público (o golden permanece retrocompatível).
 */

/**
 * Rejeita o payload legado ANTES do AJV.
 *
 * Sem este hook, `additionalProperties: false` apenas descartaria o campo e
 * o cliente acreditaria que ele foi salvo. A resposta é 400 explícita.
 */
async function rejectLegacyPostFields(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const field =
    legacyPostField(request.body) ??
    legacyPostField(request.query) ??
    // `POST /posts/designs/preview` recebe o conteúdo do dono em `data`.
    legacyPostField(
      typeof request.body === "object" && request.body !== null && !Array.isArray(request.body)
        ? (request.body as Record<string, unknown>).data
        : undefined,
    );
  if (!field) return;
  await reply.code(400).send({
    success: false,
    message: `O campo legado "${field}" foi removido; use o editor de Design v3.`,
  });
}

async function rejectUnpublishedDesignStyle(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const body = request.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const record = body as Record<string, unknown>;
  for (const field of ["overrides", "designOverrides"] as const) {
    const overrides = record[field];
    if (
      overrides &&
      typeof overrides === "object" &&
      !Array.isArray(overrides) &&
      Object.prototype.hasOwnProperty.call(overrides, "style")
    ) {
      await reply.code(400).send({
        success: false,
        message: "Dados inválidos: designOverrides.style ainda não está disponível",
      });
      return;
    }
  }
}

const postBodyProperties = {
  barbershopId: { type: "string", format: "uuid" },
  type: { type: "string", enum: ["haircut", "beard", "announcement"] },
  title: { type: "string", maxLength: 200, nullable: true },
  content: { type: "string", maxLength: 5000 },
  videoUrl: { type: "string", format: "uri", maxLength: 500, nullable: true },
  ctaText: { type: "string", maxLength: 120, nullable: true },
  format: { type: "string", enum: ["square", "portrait", "story"] },
  primaryMediaId: { type: "string", format: "uuid", nullable: true },
  secondaryMediaId: { type: "string", format: "uuid", nullable: true },
  postMode: { type: "string", enum: ["queue", "appointments", "both"] },
  scheduledFor: { type: "string", format: "date-time", nullable: true },
  status: { type: "string", enum: ["draft"] },
  designKey: { type: "string", pattern: "^[a-z0-9-]{3,64}$" },
  designVersion: { type: "integer", minimum: 1, maximum: 9999 },
  designOverrides: designOverridesJsonSchema,
  designContent: designDataJsonSchema,
} as const;

const createPostBodyJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["barbershopId", "type"],
  properties: postBodyProperties,
} as const;

const updatePostBodyJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: postBodyProperties,
} as const;

/**
 * Rotas do módulo de Posts (Design v3).
 *
 * As rotas são registradas dentro de um scope próprio com o hook
 * `postsDisabledGuard`: com `POSTS_ENABLED=false` (default) TODAS respondem
 * 404 no `onRequest` — sem tocar banco, renderizador, Cloudinary ou pool de
 * worker. O registro no OpenAPI é mantido de propósito: o golden do contrato
 * não muda conforme a flag (ver `docs/POST_SOCIAL.md`).
 */
export async function postsRoutes(app: FastifyInstance) {
  await app.register(async (scope) => {
    scope.addHook("onRequest", postsDisabledGuard);

    const posts = new PostsController();
    const media = new PostMediaController();
    const designSources = new DesignSourcesController();

    const staffGuard = [
      authenticate,
      authorize(["MASTER_ADMIN", "OWNER", "EMPLOYEE"]),
      checkSubscription,
      setRlsContext,
    ];

    // Design v3: catálogo do segmento (ETag) + prévia 540.
    scope.get(
      "/posts/designs",
      {
        preHandler: staffGuard,
        schema: {
          tags: ["Posts"],
          summary: "Catálogo público de designs do segmento do salão",
          querystring: {
            type: "object",
            additionalProperties: false,
            required: ["barbershopId"],
            properties: {
              barbershopId: { type: "string", format: "uuid" },
            },
          },
          response: {
            200: {
              type: "object",
              headers: {
                ETag: { type: "string" },
                "Cache-Control": { type: "string" },
              },
              properties: {
                success: { type: "boolean" },
                data: {
                  type: "object",
                  properties: {
                    segment: { type: "string" },
                    advertisingRestricted: { type: "boolean" },
                    icons: {
                      type: "array",
                      minItems: 8,
                      maxItems: 8,
                      items: { type: "string" },
                    },
                    designs: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          key: { type: "string" },
                          version: { type: "integer" },
                          layoutId: { type: "string" },
                          variant: { type: "object", additionalProperties: true },
                          slots: { type: "object", additionalProperties: { type: "string" } },
                          editable: { type: "object", additionalProperties: true },
                          commercialBlocks: {
                            type: "array",
                            items: {
                              type: "string",
                              enum: ["promo", "price", "services", "validity", "loyalty", "before-after"],
                            },
                          },
                          vocabulary: { type: "object", additionalProperties: { type: "string" } },
                          heroIcon: { type: "string" },
                          thumbnailUrl: { type: "string", nullable: true },
                        },
                      },
                    },
                    etag: { type: "string" },
                  },
                },
              },
            },
            304: {
              description: "Catálogo não alterado",
              headers: {
                ETag: { type: "string" },
                "Cache-Control": { type: "string" },
              },
            },
          },
        },
      },
      posts.designs.bind(posts)
    );
    // Miniatura estática por hash: conteúdo de exemplo, público e imutável.
    scope.get(
      "/posts/design-thumbnails/:file",
      {
        schema: {
          tags: ["Posts"],
          summary: "Miniatura estática imutável de um design",
          produces: ["image/jpeg"],
          params: {
            type: "object",
            additionalProperties: false,
            required: ["file"],
            properties: {
              file: { type: "string", pattern: "^[0-9a-f]{64}\\.jpg$" },
            },
          },
          response: {
            200: {
              description: "Miniatura JPEG imutável",
              type: "string",
              format: "binary",
              headers: {
                ETag: { type: "string" },
                "Cache-Control": { type: "string" },
              },
            },
            304: {
              description: "Miniatura não alterada",
              headers: {
                ETag: { type: "string" },
                "Cache-Control": { type: "string" },
              },
            },
          },
        },
      },
      posts.designThumbnail.bind(posts)
    );
    scope.post(
      "/posts/designs/preview",
      {
        preHandler: staffGuard,
        preValidation: [
          rejectLegacyPostFields,
          rejectUnpublishedDesignStyle,
        ],
        schema: {
          tags: ["Posts"],
          summary: "Prévia renderizada de um design do segmento do salão",
          body: {
            type: "object",
            additionalProperties: false,
            required: ["barbershopId", "designKey"],
            properties: {
              barbershopId: { type: "string", format: "uuid" },
              designKey: { type: "string", pattern: "^[a-z0-9-]{3,64}$" },
              designVersion: { type: "integer", minimum: 1, maximum: 9999 },
              format: { type: "string", enum: ["square", "portrait", "story"] },
              overrides: designOverridesJsonSchema,
              data: designDataJsonSchema,
            },
          },
          response: {
            200: {
              type: "object",
              properties: {
                success: { type: "boolean" },
                data: {
                  type: "object",
                  properties: {
                    imageUrl: { type: "string" },
                    warnings: {
                      type: "array",
                      items: { type: "object", additionalProperties: true },
                    },
                    suggestions: { type: "object", additionalProperties: { type: "string" } },
                    width: { type: "integer" },
                  },
                },
              },
            },
          },
        },
      },
      posts.designPreview.bind(posts)
    );
    scope.get("/posts/media", { preHandler: staffGuard }, media.list.bind(media));
    // Fontes do editor: serviços, combos e promoções do salão (preço do servidor).
    scope.get(
      "/posts/design-sources",
      {
        preHandler: staffGuard,
        schema: {
          tags: ["Posts"],
          summary: "Serviços, combos e promoções que podem virar conteúdo do post",
          querystring: {
            type: "object",
            additionalProperties: false,
            required: ["barbershopId"],
            properties: {
              barbershopId: { type: "string", format: "uuid" },
            },
          },
          response: {
            200: {
              type: "object",
              properties: {
                success: { type: "boolean" },
                data: {
                  type: "object",
                  properties: {
                    advertisingRestricted: { type: "boolean" },
                    services: { type: "array", items: { type: "object", additionalProperties: true } },
                    combos: { type: "array", items: { type: "object", additionalProperties: true } },
                    promotions: { type: "array", items: { type: "object", additionalProperties: true } },
                  },
                },
              },
            },
          },
        },
      },
      designSources.list.bind(designSources)
    );    scope.post("/posts/media/:barbershopId", { preHandler: staffGuard }, media.upload.bind(media));
    scope.patch("/posts/media/:id", { preHandler: staffGuard }, media.update.bind(media));
    scope.delete("/posts/media/:id", { preHandler: staffGuard }, media.remove.bind(media));

    // CRUD + listagem paginada por status
    scope.get("/posts", { preHandler: staffGuard }, posts.list.bind(posts));
    scope.post(
      "/posts",
      {
        preHandler: staffGuard,
        preValidation: [
          rejectLegacyPostFields,
          rejectUnpublishedDesignStyle,
        ],
        schema: {
          tags: ["Posts"],
          summary: "Cria um post no Design v3",
          body: createPostBodyJsonSchema,
        },
      },
      posts.create.bind(posts)
    );
    scope.patch(
      "/posts/:id",
      {
        preHandler: staffGuard,
        preValidation: [
          rejectLegacyPostFields,
          rejectUnpublishedDesignStyle,
        ],
        schema: {
          tags: ["Posts"],
          summary: "Atualiza um post no Design v3",
          body: updatePostBodyJsonSchema,
        },
      },
      posts.update.bind(posts)
    );
    scope.delete("/posts/:id", { preHandler: staffGuard }, posts.delete.bind(posts));

    // Ações explícitas de transição — publicar ≠ enviar WhatsApp
    scope.post("/posts/:id/publish", { preHandler: staffGuard }, posts.publish.bind(posts));
    scope.post("/posts/:id/schedule", { preHandler: staffGuard }, posts.schedule.bind(posts));
    scope.post("/posts/:id/cancel-schedule", { preHandler: staffGuard }, posts.cancelSchedule.bind(posts));
    scope.post("/posts/:id/whatsapp", { preHandler: staffGuard }, posts.sendWhatsapp.bind(posts));
    scope.get("/posts/:id/whatsapp-audience", { preHandler: staffGuard }, posts.whatsappAudience.bind(posts));

    // Compat: lista legada (rascunhos + agendados)
    scope.get("/posts/scheduled", { preHandler: staffGuard }, posts.listScheduled.bind(posts));
    scope.get("/posts/config", { preHandler: staffGuard }, posts.getConfig.bind(posts));
    scope.put("/posts/config", { preHandler: staffGuard }, posts.saveConfig.bind(posts));
  });
}
