# Mapa de domínio — Backend

Fluxo HTTP:

`Route + preHandler → Controller → UseCase → IRepository/IProvider → implementação → DB/externo`

Persistência: Prisma 6.4 + PostgreSQL (`@prisma/adapter-pg`). RLS via `setRlsContext` quando aplicável.

## Domínios → persistência (visão)

| Domínio | Rotas | Persistência principal |
|---|---|---|
| Auth / users | `/auth`, `/users` | `User`, `RefreshToken`, `UserSession` (sessões/"meus dispositivos": `GET|POST /auth/sessions*`, revogação + flags no Redis, cron `sessionsCleanup`) |
| Barbershop / schedule / logo | `/barbershops` (logo via Cloudinary: signed URL + multipart; tema/capa da página pública: `GET|PUT /barbershops/:id/page-theme` com `mode` + variantes `darkColors`/`lightColors`, `POST|DELETE .../page-theme/cover`; cartão OG: `GET .../page-theme/og-image` PNG 1200×630; redes sociais do dono no perfil: `PATCH|PUT /barbershops/:id` com `socialLinks` mapa rede → URL, exposto no `GET` público ordenado) | `Barbershop`, `Schedule`, `BarbershopPageTheme` |
| Serviços / categorias | `/services`, `/service-categories` | `Service`, `ServiceCategory` |
| Fila | `/queue` | `QueueItem` |
| NFS-e e contabilidade | `/invoices`, `/invoices/accounting`, `/invoices/health-admin`, `/invoices/provision`, webhook Notaas | `TaxInvoiceSettings`, `TaxInvoice`, `FiscalTask`. O módulo `/barbershops/:barbershopId/fiscal` é legado e limitado à simulação. |
| Agenda | `/appointments` (cancelamento pelo painel em `DELETE /:id` ou `POST /:id/cancel`; aviso ao cliente disparado uma vez após a persistência) | `Appointment` (campo `source`: `APP`, `PUBLIC` ou `WHATSAPP_OWNER_BOT`) |
| Cancelamento público pelo cliente | `/appointments/public/cancel` (link do cliente; cancela, devolve promoções e **avisa o dono por WhatsApp** — todos os cancelamentos, com destaque de urgência em <24h) | `Appointment` (`cancellationSource: CUSTOMER`) + `OwnerBotLink` (números do dono) |
| Preferências de notificação | `/notifications/preferences` (lista montada no registry; tipos por audiência: `APPOINTMENT_CANCELED` = cliente, `APPOINTMENT_CANCELED_OWNER` = dono) | `NotificationPreference` (`type` é `VarChar`, não enum — novo tipo sem migration) |
| Clientes / CRM | `/clients`, `/crm` | `SalonClient` + agregações CRM |
| Casos do cliente (advocacia) | `/clients/:id/cases` | `ClientCase` (apelido, área de atuação, nº do processo, situação, prioridade, tribunal, valores, responsável) — restrito à equipe |
| Gestão de processos (escritório) | `/cases` (pipeline, relatórios por área), `/cases/deadlines`, `/cases/holidays`, `/cases/:caseId/{overview,tasks,deadlines,events,documents}` | `ClientCase` + `CaseTask`, `CaseDeadline`, `CaseEvent`, `CaseDocument`, `OfficeHoliday` — interno do escritório, exige feature `caseManagement` do segmento |
| Contratos e assinaturas (escritório) | `/cases/contracts`, `/cases/:caseId/contracts`, `/cases/contracts/:id/{signers,send}`, `/contracts/sign/:token` (público) | `CaseContract`, `ContractSignature` — link público por token; a página de assinatura só expõe título, conteúdo e nome do signatário |
| Timesheet do processo (escritório) | `/cases/time-entries`, `/cases/:caseId/time-entries`, `/cases/:caseId/time-entries/summary` | `CaseTimeEntry` — valor derivado (minutos/60 × valor/hora) |
| Honorários de êxito (escritório) | `/cases/success-fees`, `/cases/:caseId/success-fees` | `CaseSuccessFee` — percentual sobre `awardedAmount`, valor recalculado |
| Digestão de intimações / PJe (escritório) | `/cases/intimations`, `/cases/intimations/import`, `/cases/intimations/:id` (triagem) | `CourtIntimation` — detecta número CNJ e sugere tipo de andamento |
| NFS-e do escritório | `/cases/fee-invoices`, `/cases/fee-invoices/:id/issue` | `CaseFeeInvoice` — manual ou via provedor (NFE.io / Focus NFe, exigem credenciais) |
| Alertas de prazo (escritório) | `/cases/alerts` (consulta; geração no cron diário) | `DeadlineAlert` — deduplicado por (prazo, destinatário, tipo, canal, dia) |
| Transferência entre unidades (escritório) | `/cases/transfers`, `/cases/:caseId/transfers`, `/cases/transfers/:id/respond`, `/cases/transfers/sibling-shops` | `CaseTransfer` — só entre unidades da mesma organização; move o caso e vinculados em transação |
| Casos no portal do cliente | `/client/portal/cases` (sessão do portal) | `ClientCase.shareWithClient` + `CaseEvent.visibleToClient` — sem número de processo, apelido, tribunal ou observações |
| Segmentos / gate | `/services` (público com `authenticateOptional` → `publicBookable` + `includeInternal`) | `Service.publicBookable`; config por segmento em `src/shared/segments/` (gate, publicidade, paridade `segmentParity.json`) |
| Pacotes | `/service-packages`, `/client-packages` | `ServicePackage`, `ClientPackage` |
| Produtos / estoque / retail | `/products` (CRUD, incl. `DELETE /products/:id`), inventory, sales | `Product`, movimentos, `RetailSale*` |
| Reservas de produto (vitrine pública) | `/barbershops/:id/public-products/*` (público) + `/product-reservations` (painel) + aviso ao salão em `productReservations/reservationNotify.ts` (WhatsApp + e-mail `product_reservation_alert`) | `ProductReservation` |
| Fiado / despesas | `/fiado`, `/expenses` | `Fiado`, `FiadoPayment`, `Expense*` |
| Comissões | `/commissions` | modelos de comissão |
| Assinaturas / planos / pagamentos | `/subscriptions`, `/plans`, `/payments`, webhooks | `Subscription`, `Plan`, `Invoice`, `Payment`, `BlockedEntity` |
| Feed / posts / perfil social | `/feed`, `/posts`, `/salons/:salonId/posts/:postId`, `/salons/:salonId/stories`, `/salons/:salonId/tagged`; rotas legadas `POST /posts/:id/schedule`, `POST /posts/:id/cancel-schedule`, `GET /posts/scheduled` mantidas por compat (sem consumidores no front) | `FeedPost`, `PostMedia`, `PostComment`, `PostTag`; comentários por JWT staff ou sessão OTP do cliente, marcações aprovadas pelo owner |
| Galeria de fotos do perfil público | `POST /posts/media/:barbershopId` (multipart: campos `inGallery`, `title`, `priceCents` **antes** do arquivo), `PATCH /posts/media/:id`, `GET /salons/:salonId/gallery` (público) | `PostMedia.title` (nome do serviço, ≤120) e `PostMedia.priceCents` (centavos, opcional); `inGallery=false` marca foto de biblioteca — não entra no perfil público nem conta no limite de 30 |
| Cortesia de plano (admin) | `/admin/accounts/:id/grant-plan`, `/admin/accounts/:id/revoke-plan` | `AdminPlanGrant` (separado de `Subscription`); gates de assinatura/dashboard/estoque e cobrança de trial respeitam a concessão |
| Admin | `/admin/*` | agregações + audit/notifications |
| Tráfego anônimo do site | `POST /ping` (beacon público, neutro); `GET /admin/traffic` e `GET /admin/traffic/export` (master, `internal:traffic:read`) | Redis transitório (`traffic:*`) + consolidação horária em `SiteTrafficDaily`, `SiteTrafficHourly`, `SiteTrafficOriginDaily`; `UserActivityDaily` para usuários logados distintos por dia civil |
| Tráfego das páginas públicas do salão | `POST /ping` (payload de atribuição `salon`/`salonType`/`kind`/`tab`); `GET /barbershops/:id/traffic?period=day\|week\|month\|3m\|year` (dono do salão ou `MASTER_ADMIN` com `internal:traffic:read`; `EMPLOYEE` → 403) | Redis transitório (`traffic:s:*`, HLL de hash diário com TTL 24h) + consolidação horária em `SalonTrafficDaily`, `SalonTrafficHourly`, `SalonTrafficSectionDaily`, `SalonTrafficOriginDaily`; atribuição por `target` (`b:<barbershopId>` ou `o:<organizationId>`). Detalhes em `docs/TRAFFIC_BEACON_SALON.md` |
| Admin — segmentos e CRM | `GET /admin/segments`, `PATCH /admin/barbershops/:id/segment`, `GET /admin/crm/backfill/runs` (leitura `DASHBOARD_READ`; escrita `ACCOUNTS_MANAGE`) | `Barbershop.businessSegment` + `AuditLog` (`ACCOUNT_CHANGE_SEGMENT`, com before/after, impacto e conflitos), `CrmBackfillRun.scope`/`triggeredById` |
| Admin — financeiro por salão | `GET /admin/financial/barbershops`, `GET /admin/financial/barbershops/:id`, `GET /admin/billing/statement.csv?barbershopId=` (`FINANCE_READ`) | `Invoice`, `Payment`, `Refund`, `Expense`, `Fiado` agregados por salão/período |
| Controle master do WhatsApp | `/admin/whatsapp/*` (overview, instâncias, `platform-settings` GET/PUT, salões + lote IA/assistente, conversas/transferência, logs do assistente, falhas/outbox + retry, filas + reprocess/clean) — leitura `WHATSAPP_READ`, mutação `WHATSAPP_MANAGE` | `PlatformWhatsAppSetting` (global, singleton `id=global`), `NotificationDelivery`, `NotificationOutbox`, `NotificationSuppression`, `NotificationPreference`, `Barbershop.whatsappAiEnabled`, `OwnerBotPreference`, `AiConversation`; audit em `AuditLog` |
| Notificações | `/notifications` + filas | deliveries / Evolution |
| NPS | `/admin/nps/*` (master) + `/nps/:surveyId` (público, com rate limit) | `NpsSurvey`, `NpsResponse`; gating via `NotificationPreference` (`NPS_SURVEY`) e `NotificationSuppression` |
| Referrals | `/referrals` | `ReferralCode`, `Referral` |
| Contact | `/contact` | formulário / notificação |
| Assistente no WhatsApp (dono) | `/barbershops/:id/owner-bot/*` (painel: `link-code`, `status`, `link`, `preferences` GET/PUT — Zod `ownerBotPreferencesUpdateSchema` com horário `HH:MM` e `alertTypes` do enum, `catalog` — `buildOwnerBotSegmentCatalog` por `businessSegment`, `action-logs` — filtros `limit≤100`/`from`/`to`/`commandId`/`riskClass`/`status`) + `POST /webhooks/evolution/platform` (entrada da Evolution, segredo `EVOLUTION_WEBHOOK_SECRET`) | `OwnerBotLinkCode`, `OwnerBotLink`, `OwnerBotActionLog`, `OwnerBotPreference`; fila BullMQ `owner-bot` |
| Atendente de IA no WhatsApp (cliente final) | `/barbershops/:id/ai/*` (painel: `process`, `conversations`, `conversations/:id`, `intent-logs`, `stats`, `conversations/:id/transfer`, `settings` GET/PUT — dono-only com `setRlsContext` e conferência do tenant) + `POST /webhooks/evolution/ai` (entrada da Evolution, segredo `EVOLUTION_WEBHOOK_SECRET`) | `AiConversation`, `AiMessage`, `AiIntentLog`; salão resolvido por `ClientIdentity` → `ClientSalonLink` (CONFIRMED) ou `SalonClient`; kill switch `Barbershop.whatsappAiEnabled`; fila BullMQ `whatsapp-ai` |
| Importação de planilhas | `/barbershops/:id/imports*` (upload, alvo multi-aba, mapeamento, validate/dry-run, confirm, preview, errors.csv, template por tipo, undo, cancel) — dono-only com `setRlsContext` | `ImportBatch` (10 tipos + `MIXED`), `ImportRowResult` (por aba), `ImportCreatedEntity` (snapshot `{before, applied}`); escreve em `SalonClient`, `Service`, `Appointment`, `StaffSchedule`, `Schedule`, `StaffTimeOff`, `Product`+`StockMovement`, `ServicePackage`, `ClientPackage`, `Fiado`; fila BullMQ `data-import` (ordem de dependência entre tipos). Detalhes em `docs/IMPORTACAO_PLANILHAS.md` |

O relatório de tráfego aceita `period=day|week|month|3m|6m|year|all` e `area=all|public_site|salon_public|logged_area`. `period=day` também aceita `date=YYYY-MM-DD` para um dia civil específico e `period=month` aceita `month=YYYY-MM` para um mês calendário; `date` e `month` são mutuamente exclusivos, só valam nos períodos correspondentes e não podem apontar para o futuro. Todos os dias são civis em `America/Sao_Paulo`; “Usuários logados (distintos)” conta `userId` distintos no período real. O relatório também expõe a primeira data de atividade registrada.

O relatório de tráfego **do salão** (`GET /barbershops/:id/traffic`) usa janelas estritamente móveis (não há âncora de data/mês na query): `day` = hoje, `week` = últimos 7 dias, `month` = últimos 30 dias, `3m` = 90 dias, `year` = 365 dias. `totals`/`series` contam apenas pings `kind:"visit"`; `sections` é a única métrica alimentada também pelos pings `kind:"tab"`. O escopo de leitura é o próprio salão (`b:<id>`) mais o agregado da organização (`o:<id>`) — este último apenas para o dono da organização e para o `MASTER_ADMIN`. Quando o leitor é `MASTER_ADMIN`, a rota exige `internal:traffic:read` (mesma guarda de `GET /admin/traffic`): admin interno escopado sem a permissão recebe 403. O `OWNER` do próprio salão não passa por essa guarda.

## Checkout de assinatura (implementado)

`SubscribeUseCase` + `config/paymentProviders.ts`:

| Método | Provider | Papel |
|---|---|---|
| `asaas` | Asaas | **Padrão em produção**. PIX embutido (QR). Cartão na própria página (checkout transparente): o PAN segue só até a Asaas e não é gravado. |
| `payment_link` | AbacatePay | Implementado; em prod só se habilitado via env |
| `pix` / cartão | Mercado Pago | Implementado; em prod só se habilitado via env |

Em não-produção, o fallback habilita os três. Override: `PAYMENT_PROVIDERS_ENABLED` (lista separada por vírgula).

Cartão Asaas: o formulário fica no checkout do app. O body `asaasCreditCard` é repassado à Asaas e não entra em log, idempotência nem `rawResponse`. O trial guarda só o token criptografado para o cron pós-trial.

## Testes

Há dezenas de `*.spec.ts` (unit) + pastas `tests/integration` e `tests/pentest`. Cobertura de comportamento ≠ garantia de produção.
