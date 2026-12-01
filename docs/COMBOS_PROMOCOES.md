# Combos e Promoções — regra do produto e implementação

> Documento de referência do **Sistema de Combos e Promoções**.
> Implementado em `src/modules/pricingEngine` (motor), `src/modules/catalog`
> (combos), `src/modules/promotions` (promoções/cupons) e `src/modules/offers`
> (ofertas públicas e cotação).

---

## 1. Princípio central: o preço é do servidor

- O cliente **nunca** envia preço. Só ids: `serviceId`, `comboId`, `couponCode`.
- Cadastro de combo (`POST /barbershops/:id/combos`) e item de combo
  (`POST /barbershops/:id/combos/:comboId/items`) aceitam **apenas ids**;
  `originalPrice`/`discountedPrice` de cada item são **calculados no servidor**.
- O agendamento (`POST /api/appointments`) manda `serviceId` **ou** `comboId`
  (+ `couponCode` opcional) e recebe o preço calculado.
- O mesmo motor (`priceCart`) roda na cotação, na reserva, na conclusão da
  fila e no preview do painel — uma única fonte de verdade.

## 2. Motor de preço (`src/modules/pricingEngine`)

| Arquivo | Papel |
|---|---|
| `types.ts` | Tipos canônicos (inclui `PromotionRejectionCode`) |
| `money.ts` | Dinheiro em **centavos inteiros** (`toCents`/`fromCents`/`percentOfCents`) |
| `civilTime.ts` | Dia da semana e janela de horário no fuso **America/Sao_Paulo** |
| `pricingEngine.ts` | Motor **puro** (sem I/O): linhas, empilhamento, rateio |
| `pricingService.ts` | Ponte com o banco: carrega snapshots do catálogo |
| `pricingSchema.ts` | Schemas Zod de preview/cotação |
| `appointmentPricing.ts` | Lock, 2ª passagem, consumo/devolução de promoções, `appointment_items` |

Regras:

- **Empilhamento**: por padrão **não empilha** — vale a melhor oferta (maior
  desconto em R$). Promoções `stackable` **somam entre si**, aplicadas em
  sequência sobre o saldo restante (teto = preço de tabela, piso = R$ 0).
- **Combo + promoção**: a promoção só alcança o combo quando o escopo é
  `COMBOS` (com o id do combo como alvo) ou `ALL`. Escopo `SERVICES`/`CATEGORIES`
  devolve o motivo `NOT_APPLICABLE_TO_COMBO`.
- **Total**: `soma(linhas) == total` por construção (centavos); nunca abaixo de R$ 0.
- **Arredondamento**: centavos inteiros, determinístico; o resíduo de centavos
  vai para o componente de maior preço de tabela (no rateio do combo).
- **Motivos de recusa**: cada promoção avaliada e não aplicada volta com
  `reason` (pt-BR, para a UI) e `reasonCode` (código estável, para mapear
  erro HTTP sem parsear texto).

## 3. Combos

- **Cadastro**: 2+ serviços **ativos** do **mesmo salão** (`createComboSchema`).
- **Preço**: preço **fixo** (`comboPrice`) **ou** desconto **%**
  (`discountPercent`) sobre a soma dos serviços. Com `discountPercent`, o
  desconto percentual tem precedência (mesma regra do motor).
- **Validade**: `validFrom`/`validUntil` opcionais.
- **Duração**: `durationMinutes` do combo ou, na falta, a **soma** das durações
  dos serviços.
- **Profissionais elegíveis**: **interseção** de quem atende **todos** os
  serviços do combo (+ `eligibleProfessionalIds`, quando informado). Reserva
  com profissional que não cobre todos → **400 `COMBO_STAFF_NOT_ELIGIBLE`**.
- **Rateio**: o preço final pago é rateado entre os componentes
  **proporcionalmente ao preço de tabela**; `appointment_items` guarda
  `commissionPercent`/`commissionAmount` de cada componente (o
  `CommissionEntry` legado não muda).
- **Preço dos itens do catálogo**: `originalPrice` = preço de tabela do
  serviço; `discountedPrice` = parcela do preço do combo. Ao **adicionar** ou
  **remover** um serviço, o servidor reprecifica todos os itens na mesma
  transação (a soma fecha no centavo).
- **Serviço interno** (`publicBookable = false`) não pode ser reservado pelo
  público dentro de um combo → **400 `SERVICE_NOT_PUBLICLY_BOOKABLE`**.

## 4. Promoções (cupons)

Armazenadas na tabela **`vouchers`** (modelo `Voucher` legado **estendido** —
não existe tabela nova de cupom). `code` é **opcional**: sem código, a
promoção é automática; com código, é um cupom.

- **Escopo**: `SERVICES` | `CATEGORIES` | `COMBOS` | `ALL`.
- **Tipo**: `PERCENT` | `FIXED`.
- **Estado**: `DRAFT` | `ACTIVE` | `PAUSED` (`state` nulo = linha legada,
  comportamento derivado de `isActive`).
- **Condições**: validade (`startAt`/`endAt`), dias da semana, janela de
  horário, canal (`PUBLIC`/`OWNER`), profissionais, "só no primeiro
  agendamento do cliente", limite total (`maxUses`) e limite por cliente
  (`perClientLimit`).
- **Empilhável**: `stackable` (ver §2).

### 4.1 Consumo atômico

1. **1ª passagem** (sem lock): lê candidatos e calcula.
2. `SELECT … FOR UPDATE` nas linhas `vouchers` candidatas.
3. **2ª passagem**: recalcula com os contadores já travados.
4. `consumePromotionUsages` grava `voucher_usages` e incrementa `used_count`
   com `updateMany` guardado (`usedCount < maxUses`).

Se uma promoção aplicada na 1ª passagem cair na 2ª (limite esgotado), a
reserva é recusada com **409 `PROMOTION_LIMIT_REACHED`**.

### 4.2 Cupom explícito nunca é descartado em silêncio

- `assertCouponHonored()` (em `appointmentPricing.ts`): se o cliente informou
  `couponCode` e a promoção **não entrou** no cálculo, a reserva é **recusada**
  (não cobra preço de tabela sem avisar).
- Mapeamento: `EXHAUSTED`/`CLIENT_LIMIT` → **409**; demais → **400**.
- A **cotação** (`POST /barbershops/:id/offers/quote`) e a validação de cupom
  (`POST /barbershops/:id/offers/coupon`) **não** recusam: devolvem o motivo
  da recusa para a UI avisar antes de reservar.

### 4.3 Devolução do uso

- **Cancelamento** e **no-show** marcam `voucher_usages.cancelled_at` e
  decrementam `vouchers.used_count` — o limite volta a valer **sem apagar o
  histórico**.
- O cancelamento grava `status=CANCELLED`, devolve o pacote e devolve as
  promoções **numa única transação**
  (`AppointmentCancellationRepository` → porta `IAppointmentCancellationRepository`).

## 5. Snapshot no agendamento

Colunas aditivas em `appointments`:

`listPrice`, `discountAmount`, `totalPrice`, `comboId`, `comboName`,
`promotionId`, `promotionName`, `promotionCode`, `promotionRule`,
`pricingSnapshot`.

Tabela nova `appointment_items` (`kind` = `SERVICE` | `COMBO` | `COMPONENT`):

| Campo | Papel |
|---|---|
| `kind` | `SERVICE` (linha), `COMBO` (linha), `COMPONENT` (detalhamento/rateio) |
| `unitListPrice`, `listPrice` | Preço de tabela |
| `discountAmount`, `finalPrice` | Desconto e preço final da linha |
| `durationMinutes` | Duração da linha/componente |
| `promotionId`, `promotionName`, `promotionCode` | Snapshot da promoção aplicada |
| `commissionPercent`, `commissionAmount` | Rateio de comissão (combo) |

- O snapshot é **imutável**: editar/remarcar o agendamento **não** recalcula o preço.
- `appointments.serviceId` (NOT NULL) = **primeiro componente** do combo por
  `sortOrder`; a verdade do combo fica em `appointment_items` + `appointments.comboId`.
- `pricingSnapshot` guarda a regra completa da promoção aplicada (JSON).

## 6. Fila / walk-in

- `QueueItem` é de **serviço único**: **combos não são selecionáveis** na fila.
- Promoções por serviço/categoria são aplicadas na **conclusão**, com preço
  **recalculado no servidor** — o `finalPrice` enviado pelo cliente é ignorado
  quando há promoção.
- **Divergência documentada**: o combo não existe na fila; a promoção de
  serviço não alcança um combo (só `COMBOS`/`ALL`).

## 7. Segmento `advertisingRestricted` (LAW_FIRM)

- `src/shared/segments/offersPolicy.ts` → `assertOffersAvailable()`.
- API: **403 `OFFERS_NOT_AVAILABLE`** (combos, promoções, ofertas e cotação).
- UI: a aba "Combos e Promoções" é **oculta** (`segmentGate` do front e
  `GatedModule`/`SEGMENT_GATED_MODULES` do back) — nunca há chamada de rede.

## 8. Permissões

Combos e promoções são do **dono**: `authorize(["MASTER_ADMIN", "OWNER"])`.
Não há permissão nova.

## 9. Rotas

### 9.1 Dono (MASTER_ADMIN / OWNER)

| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/barbershops/:barbershopId/combos` | Lista combos |
| POST | `/api/barbershops/:barbershopId/combos` | Cria combo (só ids) |
| PATCH | `/api/barbershops/:barbershopId/combos/:id` | Edita combo |
| DELETE | `/api/barbershops/:barbershopId/combos/:id` | Soft delete |
| POST | `/api/barbershops/:barbershopId/combos/:id/duplicate` | Duplica (inativo) |
| POST | `/api/barbershops/:barbershopId/combos/:comboId/items` | Adiciona serviço (só ids) |
| DELETE | `/api/barbershops/:barbershopId/combos/:comboId/items/:itemId` | Remove serviço |
| GET | `/api/barbershops/:barbershopId/promotions` | Lista promoções |
| POST | `/api/barbershops/:barbershopId/promotions` | Cria promoção/cupom |
| GET | `/api/barbershops/:barbershopId/promotions/:id` | Detalhe |
| PATCH | `/api/barbershops/:barbershopId/promotions/:id` | Edita |
| POST | `/api/barbershops/:barbershopId/promotions/:id/activate` | Ativa |
| POST | `/api/barbershops/:barbershopId/promotions/:id/pause` | Pausa |
| POST | `/api/barbershops/:barbershopId/promotions/:id/duplicate` | Duplica |
| DELETE | `/api/barbershops/:barbershopId/promotions/:id` | Remove (soft delete) |
| GET | `/api/barbershops/:barbershopId/promotions/:id/usages` | Usos da promoção |
| POST | `/api/barbershops/:barbershopId/pricing/preview` | Preview de preço (canal OWNER) |

### 9.2 Público (rate limit 10/min por IP)

| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/barbershops/:barbershopId/offers` | Combos e promoções visíveis |
| POST | `/api/barbershops/:barbershopId/offers/quote` | Cotação (ids → preço) |
| POST | `/api/barbershops/:barbershopId/offers/coupon` | Valida cupom (motivo da recusa) |

### 9.3 Agendamento

`POST /api/appointments` aceita `serviceId` **ou** `comboId` + `couponCode`.
Resposta inclui `listPrice`, `discountAmount`, `totalPrice`, `comboId`,
`comboName`, `promotionId`, `promotionName`, `promotionCode` e `items`.

### 9.4 Payload da cotação

`POST /offers/quote` e `POST /pricing/preview` devolvem o resultado do motor
(`pricingEngine/types.ts` → `PricingResult`): agregados em **`listTotal`**,
**`discountTotal`** e **`total`**, além de `lines` (com `listPrice`,
`discountAmount`, `finalPrice` por linha), `appliedPromotions`,
`rejectedPromotions` e `errors`. O front converte para `listPrice`/
`discountAmount` no adaptador (`normalizePricingQuote`, `frontend/src/infra/offersApi.ts`)
**sem recalcular preço**.

## 10. Isolamento multi-tenant (2 camadas)

O sistema de ofertas é **multi-tenant** e o isolamento é feito em **duas
camadas independentes**:

1. **Aplicação** — toda rota de combos/promoções/offers passa por
   `setRlsContext` (GUC `app.current_barbershop_id`) e `assertTenantParam`
   (**403** quando `user.barbershopId !== params.barbershopId`).
   `resolveComboBooking` filtra por `{ id, barbershopId }`; `priceAppointment`
   recusa cupom de outro tenant; `PromotionRepository` valida o tenant em
   `update`/`setState`/`softDelete`/`listUsages`; `CatalogUseCases` valida o
   tenant em `update`/`delete`/`duplicate`/`addComboItem`/`removeComboItem` e
   nas variações/adicionais (`findVariationTenant`/`findAddonTenant`).
2. **Banco** — RLS (`FORCE ROW LEVEL SECURITY`) com a policy
   `tenant_isolation` nas tabelas de ofertas (ver §12).

`offersMultiTenant.integration.spec.ts` cobre a camada 1 com **2 salões**
(atacando todas as rotas de combos/promoções/offers/preview/agendamento/
fila/cancelamento); `offersRls.integration.spec.ts` cobre a camada 2 com um
papel sem `BYPASSRLS`.

## 11. Módulos de Posts (opcional)

`GET /api/posts/design-sources` (dentro do scope de Posts) lista serviços,
combos e promoções que podem virar conteúdo.

- Só existe quando **`POSTS_ENABLED`** está ligado — desligado, a rota
  responde **404 `POSTS_DISABLED`** (sem chamada ao banco).
- Segmento `advertisingRestricted` → **sem** combos/promoções na resposta.

## 12. Banco de dados

Migration `20261129120000_add_combos_promotions_pricing` (aditiva):

- enums `PromotionState`, `PromotionScope`, `PromotionChannel`;
- colunas novas em `service_combos` (validade, duração, desconto %, profissionais
  elegíveis, `deleted_at`);
- colunas novas em `vouchers` (nome, escopo, alvos, empilhamento, estado, dias,
  janela, primeiro agendamento, profissionais, canais, `deleted_at`);
- `vouchers.code` → **nullable** (única alteração não-aditiva; não destrutiva);
  `NULL` é distinto no unique `(barbershopId, code)` → várias promoções
  automáticas no mesmo salão;
- `voucher_usages`: `cancelled_at`, `promotion_snapshot`;
- `appointments`: colunas de snapshot (§5);
- tabela nova `appointment_items`.

Sem `DROP`, sem alteração de tipo de coluna existente, sem backfill destrutivo.

## 13. Testes

| Suite | Arquivo | Cobertura |
|---|---|---|
| Unitário | `src/modules/pricingEngine/pricingEngine.spec.ts` (e afins) | Empilhamento, escopo, rateio, fuso, motivos de recusa |
| Unitário | `src/modules/clients/utils/ensureSalonClient.spec.ts` | Insert idempotente do cliente do CRM (sem P2002 sob concorrência) |
| Integração | `src/tests/integration/promotionsAtomicity.integration.spec.ts` | Consumo atômico (concorrência), recusa de cupom esgotado, devolução no cancelamento |
| Integração | `src/tests/integration/combosPricing.integration.spec.ts` | Preço do servidor no cadastro, reprecificação ao add/remove, snapshot no agendamento, promoção de serviço × combo, ofertas públicas |
| Integração | `src/tests/integration/offersMultiTenant.integration.spec.ts` | Isolamento entre 2 salões em todas as rotas de combos/promoções/offers/preview/agendamento/fila/cancelamento (IDOR) |
| Integração | `src/tests/integration/offersRls.integration.spec.ts` | RLS das tabelas de ofertas: papel sem `BYPASSRLS`, GUC de tenant, `42501` no `WITH CHECK` |
| Integração | `src/tests/integration/crmConcurrencyRace.integration.spec.ts` | Corrida do CRM (mesmo WhatsApp, `perClientLimit=1`): resposta 409 `PROMOTION_CLIENT_LIMIT_REACHED` em vez de 500 `P2002` |
| Integração | `src/tests/integration/offersFractionalPricing.integration.spec.ts` | Valor fracionário de `Voucher.value` (12,50% e R$ 7,35) e snapshot exato |
| Contrato | `src/tests/integration/appointmentsCharacterization.integration.spec.ts` | Snapshot da resposta de agendamento (campos de preço e `items`) |
| Contrato | `src/tests/integration/openapiContract.integration.spec.ts` | Golden OpenAPI (rotas novas) |

E2E do frontend (Playwright):

| Spec | Escopo |
|---|---|
| `frontend/e2e/offers-owner.spec.ts` | Dono cria combo e promoção pelo painel (dados mockados) |
| `frontend/e2e/offers-public-coupon.spec.ts` | Agenda pública aplica cupom e escolhe combo (dados mockados) |
| `frontend/e2e/offers-real-backend.spec.ts` | **Opt-in** (`OFFERS_REAL_BACKEND=1`) contra o backend real: 12,50% e cupom fixo R$ 7,35 |

Comandos:

```bash
# unitários (sem integração)
NODE_OPTIONS=--max-old-space-size=6144 npx vitest run --exclude "src/tests/integration/**"

# integração (Postgres local na 5442)
NODE_OPTIONS=--max-old-space-size=6144 npx dotenv -e .env \
  -v DATABASE_URL=postgresql://agendai:agendai123@localhost:5442/agendai_db \
  -v REDIS_URL=redis://localhost:6380 -v ALLOW_TEST_REDIS=1 -v NODE_ENV=test -- \
  npx vitest run --maxWorkers=1 --no-file-parallelism src/tests/integration
```

## 14. Limitações conhecidas

- **Fila/walk-in**: combos não são selecionáveis (divergência documentada em §6).
- **`Voucher.value`**: `Decimal(12,2)` no banco, lido como `number` com cast
  (`as unknown as number`) — dívida legada, fora deste escopo.
- **`audit_logs`**: a auditoria de combos/promoções usa o mecanismo existente
  (`audit_logs`), sem nova tabela.
- **RLS**: a migration `20261129130000_offers_rls` habilita RLS + `FORCE` e a
  policy `tenant_isolation` em `service_combos`, `appointment_items`,
  `vouchers` (tenant direto) e `combo_items`/`voucher_usages` (via `EXISTS`
  sobre `service_combos`/`vouchers`). Ela é **aditiva** (só `CREATE POLICY`,
  `ALTER TABLE ... ENABLE/FORCE ROW LEVEL SECURITY`) e está coberta por
  `offersRls.integration.spec.ts`. Em desenvolvimento local o papel do app é
  `SUPERUSER`/`BYPASSRLS`, então o spec cria um papel temporário
  `offers_rls_probe` (sem superusuário) para exercitar a policy de verdade.
  As demais tabelas do sistema (`appointments`, etc.) continuam **sem** RLS —
  consistente com o restante do schema; o isolamento delas é feito na camada
  de aplicação e nos guardas de rota.
