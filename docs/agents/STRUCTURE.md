# Estrutura — Backend (`agendai-back-end`)

```
agendai-back-end/
├── AGENTS.md
├── AI_GUIDE.md                 ← guia histórico (aponta para AGENTS.md canônico)
├── package.json
├── prisma/
│   ├── schema.prisma
│   ├── migrations/
│   └── seed.ts
├── system-docs/                ← MANUAL.md, api.http
├── docs/                       ← runbooks, pentest, agents/
│   └── agents/                 ← inventários deste manual
├── scripts/
└── src/
    ├── modules/                ← domínios (auth, queue, payments, products, …)
    ├── shared/
    │   ├── container/          ← DI (tsyringe) + providers
    │   ├── segments/          ← config por segmento (gate, publicidade, paridade)
    │   ├── infra/http/         ← app, server, middlewares, routes
    │   ├── infra/cron/
    │   ├── infra/queue/        ← BullMQ
    │   ├── services/           ← Evolution, idempotency, …
    │   ├── constants/
    │   └── errors/AppError.ts
    ├── libs/prismaClient.ts
    ├── config/
    └── tests/                  ← setup, integration, pentest
```

## Módulos (`src/modules/`)

Há **67** pastas em disco. `docs:check` falha se alguma não estiver listada aqui.

`addons`, `admin`, `analytics`, `appointments`, `auth`, `barbershops`, `cases`, `cash`, `catalog`, `clientPortal`, `clients`, `commissions`, `contact`, `copilot`, `corporate`, `crm`, `dataImport`, `dataExport`, `deposits`, `email`, `equipment`, `expenses`, `feed`, `fiado`, `financial`, `fiscal`, `forms`, `goals`, `integrations`, `invoices`, `loyalty`, `monitoring`, `notifications`, `nps`, `offers`, `organizations`, `outreach`, `packages`, `payments`, `plans`, `posts`, `pricing`, `pricingEngine`, `productReservations`, `products`, `profit`, `promotions`, `purchasing`, `quality`, `queue`, `recurringPackages`, `referrals`, `reputation`, `serviceCategories`, `services`, `shared`, `showcase`, `staff`, `subscriptions`, `support`, `traffic`, `users`, `visits`, `vouchers`, `waitlist`, `wallet`, `whatsappAi`, `whatsappConnection`, `whatsappOwnerBot`.

Módulos que escaparam a varredura A1–A11 e agora entram na matriz de STATUS: **pricing**, **catalog** (avançado), **purchasing** (receive → estoque), **corporate** (admin com `setRlsContext`), **dataImport** (assistente de importação de planilhas — dono-only, `setRlsContext`, fila própria `data-import`), **addons** (catálogo de adicionais, Clean Architecture domain/application/infrastructure/presentation — feature `adicionais` FASE 2).

Módulos do **sistema de combos e promoções** (ver `docs/COMBOS_PROMOCOES.md`):

- **`pricingEngine`** — motor de preço em centavos inteiros (cálculo de combos, empilhamento de promoções, rateio de comissão), civil time em `America/Sao_Paulo` e a ponte com o banco (`appointmentPricing.ts`: lock de promoções, snapshot em `appointment_items`, consumo/devolução de uso).
- **`promotions`** — CRUD de promoções (extensão de `vouchers`/`Voucher`), estados derivados, auditoria e rotas `/barbershops/:barbershopId/promotions*`.
- **`offers`** — leitura pública de ofertas, cotação e validação de cupom (`/barbershops/:barbershopId/offers*`, `/pricing/preview`).

O cancelamento de agendamento usa a porta `IAppointmentCancellationRepository` (`modules/appointments/repositories/`) com a implementação transacional `AppointmentCancellationRepository` (`modules/appointments/infra/repositories/`): `status=CANCELLED` + devolução do pacote + devolução das promoções numa única transação. Depois de persistir, `CancelAppointmentUseCase` dispara uma única vez o aviso ao cliente por `modules/appointments/services/notifyClientCancellation.ts` (fire-and-forget), que aplica preferência, opt-out, acesso do tenant, link público e mensagem sanitizada. Os testes unitários (repositório injetado) usam o caminho sem banco.

O **cancelamento público pelo cliente** (`PublicAppointmentManagementUseCase.cancel`) tem o aviso inverso: depois de gravar o cancelamento, dispara `modules/appointments/services/notifyOwnerCancellation.ts` (fire-and-forget) para avisar o **dono** por WhatsApp — em todos os cancelamentos do cliente, com destaque de urgência em <24h. O serviço reusa as guardas do aviso ao cliente (tenant demo, status encerrado, horário passado no fuso do salão, acesso de plano/assinatura via `hasOwnerBotAccess`, preferência `APPOINTMENT_CANCELED`, kill switch/pausa global e opt-out) e envia para os números vinculados ao robô do dono (`OwnerBotRepository.findActiveOwnerPhonesByShop`) pela instância da plataforma.

### Módulo de imagens de referência (`modules/appointments/referenceImages/`)

Recurso **opcional** de fotos de referência no agendamento (unha, cabelo, tatuagem, pet, veículo, foto do problema). Detalhe em [`docs/REFERENCE_IMAGES.md`](../REFERENCE_IMAGES.md).

| Peça | Caminho | Papel |
|---|---|---|
| Política (fonte única dos 23 segmentos) | `src/shared/segments/referenceImagesPolicy.ts` | ON/OFF por segmento, rótulo, limites, chave do dono |
| Rotas | `modules/appointments/referenceImages/referenceImages.routes.ts` | 7 rotas (upload público/painel, delete pendente, config, settings, list, delete) |
| Controller | `modules/appointments/referenceImages/ReferenceImageController.ts` | Leitura do multipart + tradução HTTP |
| Use cases | `modules/appointments/referenceImages/useCases/` | Upload, DeletePending, List, Delete, Cleanup, Config (Get/Update) |
| Services | `modules/appointments/referenceImages/services/` | Validação (`sharp`), vínculo, tokens, disponibilidade, remoção |
| Repository | `modules/appointments/referenceImages/repositories/IReferenceImageRepository.ts` + `infra/repositories/PrismaReferenceImageRepository.ts` | Persistência (`appointment_reference_images`) |
| Storage | `shared/container/providers/StorageProvider/IPrivateImageStorage.ts` | Porta estreita; implementação `CloudinaryStorageProvider` (upload `authenticated` + URL assinada) |

Cron: `src/shared/infra/cron/referenceImagesCleanup.cron.ts` (`17 * * * *`) — órfãs, canceladas e retenção; idempotente, com lock distribuído e registro `CronRun`.

Persistência: `AppointmentReferenceImage` (Prisma) + `Barbershop.referenceImagesEnabled`; migration `20261129140000_appointment_reference_images` (aditiva, RLS `tenant_isolation` com `FORCE`).

**DI — atenção:** o projeto roda com `tsx`/esbuild, que **não emite metadata de decorator**. Toda dependência **de classe** precisa de `@inject(Classe)` explícito no construtor (padrão já usado em `CompleteAppointmentUseCase`, `UpdateQueueItemUseCase` etc.). Sem isso o tsyringe injeta `undefined` e a rota só quebra em runtime. O teste `src/tests/integration/referenceImages.integration.spec.ts` ("DI: o container resolve os use cases…") trava esse comportamento.

Verificação real (gera imagens em memória, agenda com/sem imagens, confere a galeria, cancela e confirma a remoção — sem abrir nada): `npx tsx --env-file=.env scripts/verify-reference-images.ts` (usa o Cloudinary real; `--mock-storage` força o adaptador simulado).

`pricing` (regras de preço) e `pricingEngine` (combos/promoções) são conceitos **distintos** e não se misturam.

## Rotas HTTP (`shared/infra/http/routes/`)

Registradas via `api.ts` / `index.ts`. Inclui: auth, users, services, barbershops, queue, appointments, admin, adminFinancial, payments, webhooks, plans, fiado, expenses, barbershopFinancial, categories, feed, posts, notifications, contact, referrals, clients, packages, products, commissions, crm, ws, support (módulo próprio, `modules/support/support.routes`), productReservations (módulo próprio, vitrine pública + painel de reservas) e cases (módulo próprio, `modules/cases/routes/cases.routes` — gestão de processos do escritório, feature `caseManagement`) e caseBacklog (`modules/cases/routes/caseBacklog.routes` — contratos/assinaturas, timesheet, êxito, intimações, NFS-e, alertas e transferências).

Rotas do sistema de combos e promoções:

| Rota | Módulo | Acesso |
|---|---|---|
| `POST /api/barbershops/:barbershopId/combos/:id/duplicate` | `catalog` | dono/master |
| `GET/POST /api/barbershops/:barbershopId/promotions*` | `promotions` | dono/master |
| `POST /api/barbershops/:barbershopId/promotions/:id/{activate,pause,duplicate}` | `promotions` | dono/master |
| `GET /api/barbershops/:barbershopId/promotions/:id/usages` | `promotions` | dono/master |
| `GET /api/barbershops/:barbershopId/offers` | `offers` | pública (gate de segmento) |
| `POST /api/barbershops/:barbershopId/offers/{quote,coupon}` | `offers` | pública (gate de segmento) |
| `POST /api/barbershops/:barbershopId/pricing/preview` | `offers` | dono/master |
| `GET /api/posts/design-sources` | `posts` | staff (somente com `POSTS_ENABLED`) |

O módulo `traffic` expõe o beacon anônimo neutro `POST /api/ping` (registrado fora do child scope de CORS para que uma origem não permitida ainda receba 204) e o relatório master `GET /api/admin/traffic` + `GET /api/admin/traffic/export` (`MASTER_ADMIN` + `internal:traffic:read`). Os contadores ficam no Redis e são consolidados no PostgreSQL por um cron horário.

O assistente de importação de planilhas tem rotas próprias em
`modules/dataImport/dataImport.routes.ts` (`/barbershops/:barbershopId/imports*`,
dono-only com `setRlsContext`) e worker na fila `data-import`.

O controle master do WhatsApp fica em `modules/admin/controllers/AdminWhatsAppController.ts`
(controller fino: parse de schema + delegação), com schemas Zod em
`modules/admin/schemas/adminWhatsAppSchemas.ts`, use cases em
`modules/admin/useCases/whatsapp/` e repositórios em `modules/admin/repositories/`.
Repositórios por responsabilidade: `PlatformWhatsAppSettingsRepository`,
`AdminWhatsAppAuditRepository`, `AdminWhatsAppOverviewRepository`,
`AdminWhatsAppInstanceRepository`, `AdminWhatsAppShopRepository`,
`AdminWhatsAppConversationRepository`, `AdminWhatsAppOwnerBotLogRepository`,
`AdminWhatsAppNotificationRepository` e o gateway de filas `AdminWhatsAppQueueGateway`.
Use cases: leitura (`GetWhatsAppOverviewUseCase`, `ListWhatsAppInstancesUseCase` (paginado, estado com concorrência 5 e timeout 3 s),
`ListWhatsAppShopsUseCase`, `ListAiConversationsUseCase`, `GetAiConversationUseCase`,
`ListOwnerBotActionLogsUseCase`, `ListFailedWhatsAppNotificationsUseCase`,
`ListWhatsAppQueuesUseCase` (fila indisponível → `available: false`)) e escrita (`UpdatePlatformWhatsAppSettingsUseCase`,
`SetShopAiEnabledUseCase`, `BatchSetShopAiEnabledUseCase`, `SetShopOwnerBotUseCase`,
`BatchSetShopOwnerBotUseCase`, `ReconnectWhatsAppInstanceUseCase`,
`LogoutWhatsAppInstanceUseCase`, `TransferAiConversationUseCase`,
`RetryWhatsAppDeliveryUseCase`, `RetryWhatsAppOutboxUseCase`,
`ReprocessWhatsAppJobUseCase`, `CleanWhatsAppJobUseCase`). Rotas em
`shared/infra/http/routes/admin.routes.ts` sob `/api/admin/whatsapp/*`, protegidas por
`requireInternalPermission(WHATSAPP_READ|WHATSAPP_MANAGE)`.

Prefixo da API: **`/api`** (exceto health/métricas conforme app).

## Middlewares

`authenticate`, `authenticateOptional`, `authorize`, `checkSubscription`, `checkDashboardAccess`, `checkProductsInventoryAccess`, `setRlsContext`, `subscriptionAccessCache`, `verifyRecaptcha`, `correlationId`, `advertisingGuard` (403 em feature promocional para segmento com `advertisingRestricted`), `segmentModuleGuard` (403 em módulo oculto do segmento) e `segmentFeatureGuard` (403 quando o segmento não declara a feature exigida).

## Providers / integrações (arquivos)

| Integração | Implementação | Env (nomes) |
|---|---|---|
| Mercado Pago | `payments/services/MercadoPagoService.ts` | `MERCADOPAGO_*` |
| AbacatePay | `payments/services/AbacatePayService.ts` | `ABACATEPAY_*` |
| Asaas | `payments/services/AsaasService.ts` | `ASAAS_*` |
| Evolution WhatsApp | `shared/services/evolutionApiService.ts` (+ `whatsappNotificationService` shim) | `EVOLUTION_*` (`ZAPI_*` no `.env.example` é vestígio; sem uso no código) |
| Resend | `ResendEmailProvider` | `RESEND_*`, `EMAIL_*` |
| GCS | `GcsStorageProvider` | `GCS_*` |
| Redis / BullMQ | filas + cache assinatura | `REDIS_URL` |
| Sentry / OTEL | opcional | `SENTRY_DSN`, `OTEL_*` |
| Google OAuth | auth Google | `GOOGLE_CLIENT_*` |

Código existente ≠ habilitado em todo ambiente ≠ validado em produção.
