import { FastifyInstance } from "fastify";
import { authenticate }       from "../middlewares/authenticate";
import { authorize }          from "../middlewares/authorize";
import { checkSubscription }  from "../middlewares/checkSubscription";
import { internalTrafficGuard } from "../middlewares/internalTrafficGuard";
import { setRlsContext }      from "../middlewares/setRlsContext";
import { validateSchema }     from "../middlewares/validateSchema";
import { listBarbershopsQuerySchema } from "@/modules/barbershops/schemas/barbershopSchemas";
import { CreateBarbershopController }  from "@/modules/barbershops/useCases/createBarbershop/CreateBarbershopController";
import { ListBarbershopsController }   from "@/modules/barbershops/useCases/listBarbershops/ListBarbershopsController";
import { GetBarbershopController }     from "@/modules/barbershops/useCases/getBarbershop/GetBarbershopController";
import { UpdateBarbershopController }  from "@/modules/barbershops/useCases/updateBarbershop/UpdateBarbershopController";
import { DeleteBarbershopController }  from "@/modules/barbershops/useCases/deleteBarbershop/DeleteBarbershopController";
import { GetScheduleController }       from "@/modules/barbershops/useCases/getSchedule/GetScheduleController";
import { getPublicServiceAreas, getServiceAreas, updateServiceAreas, updateStaffAreas } from "@/modules/barbershops/useCases/serviceAreas";
import { UpdateScheduleController }    from "@/modules/barbershops/useCases/updateSchedule/UpdateScheduleController";
import { LogoController }              from "@/modules/barbershops/useCases/uploadLogo/LogoController";
import { PageThemeController }          from "@/modules/barbershops/useCases/pageTheme/PageThemeController";
import { SignImageUploadController }    from "@/modules/barbershops/useCases/signImageUpload/SignImageUploadController";
import { pageThemeIdParamsSchema }      from "@/modules/barbershops/schemas/pageThemeSchemas";
import { WhatsAppConnectionController } from "@/modules/barbershops/useCases/whatsappConnection/WhatsAppConnectionController";
import { ChangeOperationModeController } from "@/modules/barbershops/useCases/changeOperationMode/ChangeOperationModeController";
import { ShopStatusController } from "@/modules/barbershops/useCases/shopStatus/ShopStatusController";
import { GetWeatherForecastController } from "@/modules/barbershops/useCases/getWeatherForecast/GetWeatherForecastController";
import { SalonTrafficReportController } from "@/modules/traffic/presentation/SalonTrafficReportController";
import { salonTrafficQuerySchema } from "@/modules/traffic/schemas/trafficSchemas";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { z } from "zod";
import { enqueueWhatsApp } from "@/shared/infra/queue";

export async function barbershopsRoutes(app: FastifyInstance) {
  const create         = new CreateBarbershopController();
  const list           = new ListBarbershopsController();
  const get            = new GetBarbershopController();
  const update         = new UpdateBarbershopController();
  const del            = new DeleteBarbershopController();
  const getSchedule    = new GetScheduleController();
  const updateSchedule = new UpdateScheduleController();
  const logo           = new LogoController();
  const pageTheme      = new PageThemeController();
  const signImageUpload = new SignImageUploadController();
  const whatsapp       = new WhatsAppConnectionController();
  const changeMode     = new ChangeOperationModeController();
  const shopStatus     = new ShopStatusController();
  const weatherForecast = new GetWeatherForecastController();
  const salonTraffic = new SalonTrafficReportController();
  const assertOwnShop = (request: { user?: { role?: string; barbershopId?: string } }, id: string) => {
    if (request.user?.role !== "MASTER_ADMIN" && request.user?.barbershopId !== id) throw new AppError("Acesso negado", 403);
  };

  // ─── Admin — sem checkSubscription (operação de plataforma) ────────────────
  app.post("/barbershops",     { preHandler: [authenticate, authorize(["MASTER_ADMIN"]), setRlsContext] }, create.handle.bind(create));
  app.delete("/barbershops/:id", { preHandler: [authenticate, authorize(["MASTER_ADMIN"]), setRlsContext] }, del.handle.bind(del));

  // ─── Leitura pública ───────────────────────────────────────────────────────
  app.get("/barbershops",              { preHandler: [validateSchema(listBarbershopsQuerySchema, "query")] }, list.handle.bind(list));
  app.get("/barbershops/:id",          get.handle.bind(get));
  app.get("/barbershops/:id/schedule", getSchedule.handle.bind(getSchedule));
  app.get("/barbershops/:id/staff",    get.listStaff.bind(get));

  // ─── Edição com assinatura (PUT e PATCH aceitos — o front usa PATCH) ──────
  app.put("/barbershops/:id",            { preHandler: [authenticate, authorize(["MASTER_ADMIN", "OWNER"]), checkSubscription, setRlsContext] }, update.handle.bind(update));
  app.patch("/barbershops/:id",          { preHandler: [authenticate, authorize(["MASTER_ADMIN", "OWNER"]), checkSubscription, setRlsContext] }, update.handle.bind(update));
  app.get("/barbershops/:id/area-hours", getPublicServiceAreas);
  app.get("/barbershops/:id/areas", { preHandler: [authenticate, authorize(["MASTER_ADMIN", "OWNER", "EMPLOYEE"]), setRlsContext] }, getServiceAreas);
  app.put("/barbershops/:id/areas/staff/:userId", { preHandler: [authenticate, authorize(["MASTER_ADMIN", "OWNER"]), checkSubscription, setRlsContext] }, updateStaffAreas);
  app.put("/barbershops/:id/areas", { preHandler: [authenticate, authorize(["MASTER_ADMIN", "OWNER"]), checkSubscription, setRlsContext] }, updateServiceAreas);
  app.put("/barbershops/:id/schedule",   { preHandler: [authenticate, authorize(["MASTER_ADMIN", "OWNER"]), checkSubscription, setRlsContext] }, updateSchedule.handle.bind(updateSchedule));
  app.patch("/barbershops/:id/schedule", { preHandler: [authenticate, authorize(["MASTER_ADMIN", "OWNER"]), checkSubscription, setRlsContext] }, updateSchedule.handle.bind(updateSchedule));

  const ownerWhatsAppGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER"]),
    checkSubscription,
    setRlsContext,
  ];
  app.get("/barbershops/:id/whatsapp", { preHandler: ownerWhatsAppGuard }, whatsapp.status.bind(whatsapp));
  app.get("/barbershops/:id/weather", { preHandler: ownerWhatsAppGuard }, weatherForecast.handle.bind(weatherForecast));

  // ─── Tráfego das páginas públicas do salão (leitura do dono) ───────────────
  //
  // GET /barbershops/:id/traffic?period=day|week|month|3m|year
  //   - autenticado (bearer): anônimo → 401;
  //   - apenas o OWNER daquele salão (e o MASTER_ADMIN): outros donos e
  //     EMPLOYEE → 403;
  //   - MASTER_ADMIN precisa de `internal:traffic:read` (mesma guarda de
  //     `/admin/traffic`): admin interno escopado sem essa permissão → 403;
  //   - a query tem APENAS `period`: qualquer outro valor/parâmetro → 400.
  app.get(
    "/barbershops/:id/traffic",
    {
      preHandler: [
        authenticate,
        authorize(["MASTER_ADMIN", "OWNER"]),
        async (request) => {
          const { id } = request.params as { id: string };
          assertOwnShop(request, id);
        },
        // Só o MASTER_ADMIN é afetado: o OWNER não passa por verifyInternalAdmin.
        internalTrafficGuard,
        validateSchema(salonTrafficQuerySchema, "query"),
        checkSubscription,
        setRlsContext,
      ],
      schema: {
        tags: ["Barbershops"],
        summary: "Relatório de tráfego das páginas públicas do salão (leitura do dono)",
        // O schema aqui é DESCRITIVO: a validação (e o formato do erro 400)
        // ficam por conta do `validateSchema(salonTrafficQuerySchema, "query")`.
        // Declarar `enum`/`required` aqui faria o Fastify responder 400 antes
        // do zod, com outro formato de erro.
        querystring: {
          type: "object",
          properties: {
            period: {
              type: "string",
              description:
                "Janela móvel calculada no servidor (fuso America/Sao_Paulo): day (hoje), week (7 dias), month (30 dias), 3m (90 dias) ou year (365 dias). Obrigatório.",
            },
          },
        },
        response: {
          200: {
            description: "Relatório de tráfego do salão",
            type: "object",
            properties: {
              success: { type: "boolean" },
              // `additionalProperties: true` — sem isso o serializador do
              // Fastify (fast-json-stringify) esvaziaria o objeto `data`.
              data: { type: "object", additionalProperties: true },
            },
          },
        },
      },
    },
    salonTraffic.handle.bind(salonTraffic),
  );
  app.post("/barbershops/:id/whatsapp/connect", { preHandler: ownerWhatsAppGuard }, whatsapp.connect.bind(whatsapp));
  app.post("/barbershops/:id/whatsapp/disconnect", { preHandler: ownerWhatsAppGuard }, whatsapp.disconnect.bind(whatsapp));

  app.get("/barbershops/:id/queue-alert", { preHandler: ownerWhatsAppGuard }, async (request, reply) => {
    const { id } = request.params as { id: string };
    assertOwnShop(request, id);
    const shop = await prisma.barbershop.findUnique({ where: { id }, select: { queueAlertEnabled: true, queueAlertThreshold: true, queueAlertPhone: true, whatsapp: true, evolutionInstanceName: true, operationMode: true } });
    if (!shop) throw new AppError("Salão não encontrado", 404);
    const currentWaiting = await prisma.queueItem.count({ where: { barbershopId: id, status: "WAITING" } });
    return reply.send({ success: true, data: { enabled: shop.queueAlertEnabled, threshold: shop.queueAlertThreshold, phone: shop.queueAlertPhone || shop.whatsapp, currentWaiting, exceeded: currentWaiting > shop.queueAlertThreshold, whatsappConnected: Boolean(shop.evolutionInstanceName?.trim() || process.env.EVOLUTION_INSTANCE_NAME?.trim()), queueEnabled: shop.operationMode !== "APPOINTMENTS_ONLY" } });
  });

  app.patch("/barbershops/:id/queue-alert", { preHandler: ownerWhatsAppGuard }, async (request, reply) => {
    const { id } = request.params as { id: string };
    assertOwnShop(request, id);
    const body = z.object({ enabled: z.boolean(), threshold: z.number().int().min(1).max(100), phone: z.string().max(20).optional().nullable() }).parse(request.body);
    const phone = body.phone?.replace(/\D/g, "") || null;
    if (body.enabled && (!phone || phone.length < 10 || phone.length > 13)) throw new AppError("Informe um WhatsApp válido para receber o alerta.", 400);
    const shop = await prisma.barbershop.update({ where: { id }, data: { queueAlertEnabled: body.enabled, queueAlertThreshold: body.threshold, queueAlertPhone: phone, queueAlertUpdatedAt: new Date() }, select: { queueAlertEnabled: true, queueAlertThreshold: true, queueAlertPhone: true } });
    return reply.send({ success: true, data: { enabled: shop.queueAlertEnabled, threshold: shop.queueAlertThreshold, phone: shop.queueAlertPhone } });
  });

  app.post("/barbershops/:id/queue-alert/test", { preHandler: ownerWhatsAppGuard }, async (request, reply) => {
    const { id } = request.params as { id: string };
    assertOwnShop(request, id);
    const shop = await prisma.barbershop.findUnique({ where: { id }, select: { name: true, whatsapp: true, queueAlertPhone: true, evolutionInstanceName: true } });
    const destination = shop?.queueAlertPhone || shop?.whatsapp;
    const instanceName = shop?.evolutionInstanceName?.trim() || process.env.EVOLUTION_INSTANCE_NAME?.trim();
    if (!shop || !destination || !instanceName) throw new AppError("Configure e conecte o WhatsApp antes de enviar o teste.", 400);
    await enqueueWhatsApp({ phone: destination, instanceName, barbershopId: id, sourceType: "QUEUE_CAPACITY_TEST", deduplicationKey: `queue-capacity-test:${id}:${Date.now()}`, notificationType: "QUEUE_CAPACITY_ALERT", message: `✅ *Teste de alerta de fila*\n\nO alerta de fila cheia do *${shop.name}* está configurado corretamente.` });
    return reply.send({ success: true, data: { sent: true } });
  });

  // ─── Modo de atendimento ─────────────────────────────────────────────────
  app.patch(
    "/barbershops/:id/operation-mode",
    { preHandler: [authenticate, authorize(["MASTER_ADMIN", "OWNER"]), checkSubscription, setRlsContext] },
    changeMode.handle.bind(changeMode)
  );

  const ownerFloorGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER"]),
    checkSubscription,
    setRlsContext,
  ];
  app.patch("/barbershops/:id/manual-status", { preHandler: ownerFloorGuard }, shopStatus.setManualStatus.bind(shopStatus));
  app.patch("/barbershops/:id/queue-status", { preHandler: ownerFloorGuard }, shopStatus.setQueueStatus.bind(shopStatus));

  // ─── Logo — Fluxo 1: Signed URL (upload direto cliente → Cloudinary) ──────
  //
  // GET  /barbershops/:id/logo/upload-url?mimeType=image/jpeg
  //   → Retorna { uploadUrl, publicUrl, objectName, expiresInSeconds }
  //     (assinatura Cloudinary; public_id determinístico agendaja/{id}/logo/logo)
  //
  // PUT  {uploadUrl}   ← feito pelo cliente diretamente no Cloudinary
  //   Content-Type: image/jpeg
  //
  // PATCH /barbershops/:id/logo
  //   Body: { logoUrl: "<publicUrl retornado acima>" }
  //   → Confirma e salva no banco
  const ownerLogoGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER"]),
    checkSubscription,
    setRlsContext,
  ];
  const logoUploadRateLimit = { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } };

  app.get(
    "/barbershops/:id/logo/upload-url",
    { preHandler: ownerLogoGuard, ...logoUploadRateLimit },
    logo.getUploadUrl.bind(logo)
  );

  app.patch(
    "/barbershops/:id/logo",
    { preHandler: ownerLogoGuard, ...logoUploadRateLimit },
    logo.confirmLogo.bind(logo)
  );

  // ─── Logo — Fluxo 2: Upload direto via multipart (cliente → backend → Cloudinary) ─
  //
  // POST /barbershops/:id/logo/upload
  //   Content-Type: multipart/form-data
  //   Body: campo "logo" com o arquivo (JPEG, PNG ou WebP, 1:1)
  //   → Valida magic bytes + sharp (dimensões/proporção), sobe no Cloudinary
  //     (public_id determinístico agendaja/{id}/logo/logo) e grava logoUrl.
  app.post(
    "/barbershops/:id/logo/upload",
    { preHandler: ownerLogoGuard, ...logoUploadRateLimit },
    logo.uploadDirect.bind(logo)
  );

  // ─── Logo — Remoção ────────────────────────────────────────────────────────
  //
  // DELETE /barbershops/:id/logo
  //   → Apaga do Cloudinary (e legado GCS, best-effort) e limpa logoUrl
  app.delete(
    "/barbershops/:id/logo",
    { preHandler: ownerLogoGuard, ...logoUploadRateLimit },
    logo.deleteLogo.bind(logo)
  );

  // ─── Tema da página pública (aparência) ───────────────────────────────────
  //
  // GET    /barbershops/:id/page-theme  (público, cache 60s; data null = padrão)
  // PUT    /barbershops/:id/page-theme  (dono; valida contraste de texto WCAG AA)
  // POST   /barbershops/:id/page-theme/cover  (multipart campo "cover"; legado/fallback)
  // POST   /barbershops/:id/uploads/sign      (dono; credenciais p/ upload direto ao Cloudinary)
  // POST   /barbershops/:id/page-theme/cover/confirm (dono; valida recurso no Cloudinary e grava)
  // DELETE /barbershops/:id/page-theme/cover
  app.get(
    "/barbershops/:id/page-theme",
    { preHandler: [validateSchema(pageThemeIdParamsSchema, "params")] },
    pageTheme.getPublic.bind(pageTheme)
  );

  // GET /barbershops/:id/page-theme/og-image (público; PNG 1200×630 cacheado 1h)
  app.get(
    "/barbershops/:id/page-theme/og-image",
    { preHandler: [validateSchema(pageThemeIdParamsSchema, "params")] },
    pageTheme.getOgImage.bind(pageTheme)
  );

  const ownerPageThemeGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER"]),
    checkSubscription,
    setRlsContext,
  ];
  app.put(
    "/barbershops/:id/page-theme",
    {
      preHandler: [...ownerPageThemeGuard, validateSchema(pageThemeIdParamsSchema, "params")],
      config: { rateLimit: { max: 30, timeWindow: "10 minutes" } },
    },
    pageTheme.update.bind(pageTheme)
  );
  app.post(
    "/barbershops/:id/page-theme/cover",
    {
      preHandler: [...ownerPageThemeGuard, validateSchema(pageThemeIdParamsSchema, "params")],
      config: { rateLimit: { max: 10, timeWindow: "10 minutes" } },
    },
    pageTheme.uploadCover.bind(pageTheme)
  );
  app.delete(
    "/barbershops/:id/page-theme/cover",
    {
      preHandler: [...ownerPageThemeGuard, validateSchema(pageThemeIdParamsSchema, "params")],
      config: { rateLimit: { max: 10, timeWindow: "10 minutes" } },
    },
    pageTheme.deleteCover.bind(pageTheme)
  );

  // ─── Upload assinado de imagem (cliente → Cloudinary direto) ───────────────
  //
  // POST /barbershops/:id/uploads/sign
  //   Body: { kind: "cover" | "logo" }
  //   → { cloudName, apiKey, uploadUrl, folder, publicId, timestamp, signature,
  //       expiresInSeconds, params } — assinatura server-side; o cliente envia
  //       FormData (params + arquivo) direto para uploadUrl.
  //   Sem limite de peso no app: o Cloudinary aplica o limite do plano.
  app.post(
    "/barbershops/:id/uploads/sign",
    {
      preHandler: [...ownerPageThemeGuard, validateSchema(pageThemeIdParamsSchema, "params")],
      config: { rateLimit: { max: 20, timeWindow: "10 minutes" } },
    },
    signImageUpload.handle.bind(signImageUpload)
  );

  // POST /barbershops/:id/page-theme/cover/confirm
  //   Body: { publicId: string, version?: number }
  //   → back consulta o recurso no Cloudinary (autoridade): pasta/formato
  //     precisam bater com COVER_IMAGE_SPEC (dimensões livres); asset fora →
  //     destroy + 400. Grava coverWidth/Height p/ o front recortar sem ampliar.
  app.post(
    "/barbershops/:id/page-theme/cover/confirm",
    {
      preHandler: [...ownerPageThemeGuard, validateSchema(pageThemeIdParamsSchema, "params")],
      config: { rateLimit: { max: 20, timeWindow: "10 minutes" } },
    },
    pageTheme.confirmCover.bind(pageTheme)
  );
}
