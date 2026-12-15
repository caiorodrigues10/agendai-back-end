# Revisão e correção dos bots de WhatsApp — relatório OpenCode

**Data:** 2026-12-15 · **Base:** HEAD `c4df763` · **Escopo:** bot do dono (`whatsappOwnerBot`), atendente de IA do cliente (`whatsappAi`), filas/workers de WhatsApp e remetentes de alerta correlatos.
**Método:** leitura de `AGENTS.md` + `docs/agents/GRAPHIFY.md`, consulta ao Graphify (`graphify query "WhatsApp bot Evolution webhook client owner"`, 570 nós no domínio) e 4 auditorias paralelas somente-leitura por subagentes (auth/idempotência/fila; Evolution/alertas/fuso; unidade/handoff/conversa; PROCESS_ROLE/perf/monitoramento). Cada achado foi verificado no código antes da edição. Grafo atualizado ao fim (`graphify update .` — 14.953 nós; `graphify-out/` é gitignored, sem diff).

Nenhum commit/push foi feito. Nenhum banco foi alterado (`db push` não usado; a única migration é **arquivo novo, não aplicado**).

---

## 1. Prioridade por prioridade

### P1 — Revalidação antes de comando sensível/leitura protegida
- **Bot do dono (texto):** `ownerBotRepository.findActiveLinksByPhone/findActiveLinksByUser` agora filtram `user {active, role:"OWNER"}` e `barbershop {active}`; `ownerBotService.validLinks()` ainda exige que o número que escreve seja o **telefone cadastrado no salão** (`normalize(shop.whatsapp) === phone`), dono OWNER ativo e loja ativa — antes, dono desativado/rebaixado mantinha READ financeiro/clientes e WRITE/SENSITIVE até revogarem o vínculo.
- **Push do dono:** `findActiveOwnerPhonesByShop` com o mesmo filtro (não entrega agenda/financeiro a dono inativo/não-OWNER).
- **Mídia:** caminho já revalidava (com log `BLOCKED`); ganhou a checagem de telefone da loja (passo 2b) e passou a usar vínculos brutos para preservar a ordem de recusas/auditoria.
- **Bot do cliente:** no **passo de confirmação** do agendamento guiado, `answerForSalon` reconfere `resolveSalonsByPhone(phone)` contendo o salão — vínculo revogado (portal/CRM) não conclui booking. (A rota `shop-*` continua sem exigir cadastro prévio na primeira conversa — comportamento de produto existente, testes fixam isso.)

### P2 — Operações duplicadas / concorrência / transação
- **Lock distribuído por conversa** nos workers dos dois bots (`phoneLock.ts`, via `RedisDistributedLock` existente): mensagens do mesmo telefone são serializadas entre processos; sem lock, o job lança erro e o BullMQ reagenda com backoff. Redis fora → degrada para processar sem lock (dedupe por mensagem continua).
- **Idempotência de operação do dono:** todo fluxo de confirmação ganha `operationId` (UUID gerado no prompt; fluxos legados ganham ao entrar em `CONFIRM`), consumido uma única vez via `consumeOperation` (SET NX) antes de executar comando ou ação legada confirmada.
- **Campanhas:** chave de dedup determinística por salão/dia (fuso da loja)/telefone (antes dependia do `campaign.id` recém-criado — reconfirmar reenviava para todos); `sendToShopClient` honra `idempotencyKey` via ledger quando declarada.
- **Transações:** vínculo por código vira transação única (`createLinkConsumingCode`: consumo condicional `PENDING` + revogar outros + criar); troca inbound/outbound+log da IA vira `createExchange` transacional (com fallback para fakes de teste); `findOrCreateConversation` tolera corrida com P2002.
- **Migration nova** `20261215120000_whatsapp_active_uniques` (prefixo > teto atual `20261214120000`, conforme regra do `AGENTS.md`): dedupe determinístico prévio + índices únicos parciais — 1 conversa `ACTIVE` por (salão, telefone) e 1 vínculo ativo por (telefone, salão). **Não aplicada** (nenhum banco tocado). Índices parciais não são expressáveis no schema Prisma 6: um `prisma migrate diff --from-schema-datamodel` futuro os apontaria como drift — não removê-los sem substituir a garantia. Antes do primeiro deploy com ela, rodar `prisma migrate status`/diff nos alvos (o dedupe embutido torna o `CREATE UNIQUE INDEX` seguro; ainda assim conferir duplicatas em produção).

### P3 — Recuperação e retry
- **Dois bots:** novo ciclo `beginMessageProcessing → completeMessageProcessing` (PROCESSING com TTL curto; DONE só após processar). Exceção transitória **libera a chave e relança** — o retry do BullMQ (attempts/backoff já configurados) reprocessa em vez de encontrar a marca e perder a mensagem. `markMessageSeen` permanece para compatibilidade.
- **Bot do dono:** ação legada confirmada que falha com erro **transitório** (não-`AppError`) mantém o fluxo para nova confirmação; erro de negócio encerra. Erro de comando de registry já preservava o fluxo (caminho de erro não salva estado limpo).
- **Push:** ver P4.

### P4 — Registro de envios Evolution
- **Push do dono:** `markPushSent` só quando **todos** os telefones confirmam; falha parcial/total deixa desmarcado e o próximo tick do cron retenta (antes marcava sempre e bloqueava o retry do dia).
- **Lembretes:** `reminderSentAt` **não** é mais marcado no enqueue. No modo legado/sombra, o `whatsappWorker` marca somente após `sendWhatsAppMessage` confirmar sucesso (falha total após retries não marca — o agendamento volta a ser elegível). No modo active, a marca continua pelo caminho V2 existente. Contagem `sent` ignora entregas `SKIPPED`.
- **Alertas de prazo:** status `SENT` só com ao menos um aceite (não-SKIPPED); sem instância do salão ou todos SKIPPED/sem telefone → `FAILED` com motivo (antes marcava SENT sem enviar).
- **Atendente tardio (late):** `report.sent` só conta ramo efetivamente aceito (cliente e/ou staff).
- **Campanha do dono:** conta só aceites não-SKIPPED; status da campanha reflete o resultado (`SENT`/`FAILED`/`QUEUED`).
- **Retry V2:** `scheduleNotification` com entrega `FAILED` recente (<7d) deriva **uma** entrega retry determinística (`{chave}:retry:{id8}`) — chamadas repetidas com a mesma chave retomam a retry em vez de morrer no dedup (o dispatcher só pega outbox `PENDING`).
- **Checked OK (sem mudança):** `notificationWorker` (V2) já marca SENT só com `result.ok`; outreach idem.

### P5 — Seleção de estabelecimentos
- **Cliente:** unidade escolhida é persistida (`whatsappai:selected:{phone}`, TTL 30d) e consultada antes de re-listar; a mensagem seguinte **não** é descartada nem re-pergunta. Limpeza da seleção pendente só após o salão aceitar a conversa. Seleção aceita `2.`, `unidade 2`, `opção 2` e o **nome** da unidade.
- **Dono:** a resposta `SELECT` é consumida **antes** de `resolveContext` (antes, sem unidade ativa o serviço só repetia a lista — loop sem saída para a primeira escolha multi-loja); o texto que disparou a pergunta é **repetido após a escolha** (`pendingReplayText`). Unidade escolhida persiste em chave longa (`ownerbot:selected:{phone}`, 30d) além do estado de 15 min. Ordenação das listas unificada (`linkedAt asc` + nome) nos dois fluxos. Índice aceita `2.`/`unidade 2`/`opção 1`.

### P6 — Transferência humana persistente (IA)
- Conversa `TRANSFERRED_TO_HUMAN` é detectada a cada mensagem (`findTransferredConversation`): o bot **não responde** — a mensagem é gravada na conversa transferida e o outcome é `transferred_human`. Agendamento em andamento é descartado na transferência.
- **Retorno explícito:** frases `voltar ao bot`/`quero o bot`/`quero a ia` (e similares) chamam `returnToBot` (status volta a `ACTIVE`, `endedAt=null`); endpoint de painel `POST .../ai/conversations/:id/return-to-bot` com o mesmo efeito.
- Saídas do booking guiado para atendente (`atendente` no meio da conversa, sem serviços, falha ao ver horários, sem contato) ganham `needsHuman` e transferem a conversa de verdade.

### P7 — Preferências de alerta unificadas
- Helper único `shouldSendOwnerAlert(prefs, tipo?)` em `ownerBotPreferences.ts`: exige `enabled && !blocked && alertsEnabled`; com `alertTypes` não-vazia, só os tipos listados (vazia = todos — compatibilidade com o padrão histórico `[]`). Aplicado em: cancelamento ao dono (`CANCELLATION`, além da `NotificationPreference` existente), alerta de atraso ao staff (`CLIENT_LATE`), alertas de prazo (sem tipo específico), entrada na fila, capacidade de fila e reserva de produto. Antes, `alertsEnabled`/`alertTypes` eram preferências mortas (zero checagens no envio) e vários remetentes ignoravam até `enabled/blocked`.
- Tipos sem remetente hoje (`FREE_SLOT`, `LOW_STOCK`, `GOAL_RISK`, `PAYMENT_DUE`, `INSTANCE_OFFLINE`) continuam sem emissor — o gate já está pronto para quando existirem.

### P8 — Fusos horários
- **Bot do dono:** contexto passa a carregar `timezone` do salão (selecionado nos vínculos); `buildEntities`/`buildCommandContext` e todos os `todayIn*` do serviço usam esse fuso (antes `"America/Sao_Paulo"` fixo — `actions.shopTimezone()` existia e nunca era chamado). `dateParser` ganha `todayInTimezone()` tolerante a fuso inválido. `toLocale*` sem fuso em account/client/staff commands agora usa `ctx.timezone`.
- **Lembretes:** instante agendado via `shopDateTimeInstant` no fuso do salão (antes `-03:00` fixo); formatação da previsão de fila idem; janela do repositório alargada (±1 dia) com filtro fino de "hoje" **por salão** no use case.
- **Agendamento:** `appointmentQueries` (slots), `PublicAppointmentManagementUseCase` (prazo de cancelar/remarcar e janela urgente) e `assertAppointmentBookable` (instante do combo) trocam `-03:00` fixo por `shopDateTimeInstant(date, time, tzDoSalão)`.

### P9 — PROCESS_ROLE, workers e agendadores
- **Gate de papel nos workers:** nenhum `ensure*Worker` sobe worker em processo `api`/`scheduler` (enfileirar continua funcionando; quem executa é o processo `worker`/`all`). Vale para whatsapp, whatsapp-ai, owner-bot, email, outreach, data-import, data-export e post-broadcast. (Antes, todo enqueue subia worker in-process ignorando o papel.)
- **Modo persistente:** worker iniciado via `start*` (servidor em papel worker/all) **não para por idle** — antes o auto-stop de 60s deixava jobs órfãos num processo worker dedicado. `ensure*` (mais barato de subir) mantém o auto-stop.
- **Post-broadcast órfão:** `startPostBroadcastWorker` não era chamado pelo servidor; agora é (exportado no barrel `workers.ts` e incluído no boot), com modo persistente e `lockDuration` de 300s.
- **Lock de stall:** `lockDuration: 120s` nos workers de bot/whatsapp/notificações (antes o default de 30s fazia job longo ser retentado em paralelo) + handler `stalled` com log estruturado.
- **Crons idempotentes:** `registerCrons` com guarda — segunda chamada é ignorada com warn (node-cron duplicaria todas as tarefas).
- **Sinais cedo:** SIGINT/SIGTERM registrados no início de `start()` (antes só após `listen` — SIGTERM durante o boot matava sem drenar).
- **Records:** runtime continua falhando rápido em produção para papel inválido via `env.ts` (não alterado); `processRole.ts` segue como resolvedor dos gates — a divergência com o `docker-entrypoint.sh` (default `api`, rejeita `all`/maiúsculas) **permanece como risco documentado** (item R3).

### P10 — Memória/CPU/consultas (Render Free, sem mudar comportamento)
- Timeouts de 10s (`AbortSignal.timeout`) nos `fetch` de envio texto/mídia da Evolution que não tinham deadline (um envio pendurado segurava slot e disparava stall → duplicidade).
- Serviço **singleton** nos workers dos bots (antes `new` por job jogava fora store/actions — inclusive o fallback em memória do Redis entre mensagens).
- `touchLink` throttled (UPDATE no máximo 1×/hora por vínculo); settings da plataforma com **single-flight** (TTL de 5s mantido).
- IA: booking já lido na entrada é reaproveitado no `answerForSalon` (antes relido); tetos `take: 100` serviços no contexto e `take: 200` mensagens recentes; `listEnabledPreferences` com `take: 1000`.
- Fallbacks em memória dos dois stores: expiração por TTL alinhada ao Redis + poda/`prune` (nada cresce sem bound); `segmentCache` varre vencidos ao atingir 1000 entradas.
- Concorrência dos workers via `BOT_WORKER_CONCURRENCY` (1–10, default 5) — recommendation: no Render Free em papel `all`, usar 1–2.
- **Não feito de propósito:** mesclar `getAiSettings + hasAccess + getSalonContext` numa query só e remover o `hasAccess` duplicado do bot do dono (são revalidações da P1; fundi-los muda contrato/risco sem ganho funcional). A checagem de handoff adiciona 1 leitura por mensagem na IA — custo aceito pela correção P6.

### P11 — Compreensão conversacional (nos limites atuais)
- **Dono:** confirmação aceita `sim!`, `confirmado`, `pode confirmar`, `isso mesmo`, `tá bom`, `👍` (e negações `não quero`, `melhor não`); `CONFIRMAR` maiúsculo para ação sensível **mantido** de propósito. Abort universal dentro de fluxo (`cancelar/cancela/parar/esquece/sair/desfazer/desisto`) antes dos passos — `CLIENT_NAME` não aceita mais "quero sair" como nome. Comando casado pelo registry roda **antes** de saudação/troca de unidade (`"oi, como foi o faturamento?"` executa o pedido). Memória curta carrega `barbershopId` e é limpa (junto com undo/flow) ao trocar de unidade.
- **Cliente (booking):** parser único `parseBookingAffirmation` (sim/confirmações compostas/emoji positivo; não/melhor não; desistir/sair/cancelar; token `atendente` → humano) aplicado no início do fluxo e no passo confirm; nome não aceita comando; seleção de serviço por número flexível ou por nome.
- **Cliente (intenção):** prioridade de desempate explícita (humano > preço > endereço > remarcar > horário > agendar…); negação (`não quero agendar`) derruba scheduling/reschedule; sinônimos `custa quanto`, `qual o valor`, `onde vocês ficam`, `que horas abre/fecha`.

### P12 — Monitoramento
- **`/internal/health`:** ganha `memory` (`process.memoryUsage()`) e `workers` (heartbeat de worker/scheduler com timestamp; ausente com Redis ok → `degraded`, sem Redis → `unknown` sem degradar). Antes, worker morto com Postgres/Redis saudáveis reportava `ok`.
- **Overview admin:** novo campo `allQueues` com contagens (wait/active/completed/failed/delayed) das **9 filas** do processo — email, post-broadcast, outreach, data-import, data-export e notifications-v2 estavam invisíveis.
- **Workers:** handlers `completed` logando `durationMs`/`attemptsMade` e `stalled` (antes nenhum existia nos bots; só `failed`).
- **Dashboard do dono:** monitoramento passa a varrer também `whatsapp-ai`, `owner-bot`, `outreach`, `data-import`, `data-export` e **mascara** ids de job com sequências de dígitos (telefones em chaves de dedup não vazam mais crus).
- **Logs:** erros de conexão Redis saem pelo pino (`getModuleLogger("redis")`) em vez de `console.error` sem redação/correlação.
- **Não feito:** probe agendado de instâncias Evolution com persistência de estado/transição (exige desenho de scheduler+armazenamento novo — fora do escopo mínimo; fica como R4).

---

## 2. Testes

### Novos/alterados por correção
- `ownerBotStore.spec.ts` (+4): begin/complete/release, unidade selecionada, operação única, expiração do fallback.
- `whatsappAiStore.spec.ts` (novo, +3): idem + expiração de seleção.
- `phoneLock.spec.ts` (novo, +3): adquire/libera, ocupado relança, Redis fora degrada.
- `processRole.spec.ts` (+2): gate de workers por papel, clamp de concorrência.
- `whatsappAiBooking.spec.ts` (+5): confirmações variadas/emoji, `melhor não`, `needsHuman`, comando-não-é-nome, parser.
- `whatsappAiIntent.spec.ts` (+3): empate humano, negação, sinônimos.
- `whatsappAiService.spec.ts` (+3): unidade persiste na mensagem seguinte, handoff persistente + retorno ao bot, falha transitória libera retry. Mock-base ganhou `findTransferredConversation/returnToBot`.
- `ownerBotService.spec.ts` (+4): dono desativado perde acesso, primeira escolha multi-loja sem loop + replay, confirmação duplicada não reexecuta, falha transitória libera retry.
- `ownerBotPush.spec.ts` (+1): não marca enviado sem confirmação do provedor.
- `intentParser.spec.ts` (+3): variações de confirmação/negação/seleção.
- `notifyOwnerCancellation.spec.ts` (+2 e mock): alertas mudos e `alertTypes` sem `CANCELLATION` não enviam.
- `appointmentReminders.spec.ts`, `appointments.spec.ts`, `queue.spec.ts`, `NotifyLateAppointmentsUseCase.spec.ts`: expectativas migradas para o novo contrato (worker marca; `sent` honesto; data de hoje dinâmica).
- `evolutionWebhook.consumers.spec.ts`: helper normaliza caminhos Windows (barras) — era falha pré-existente de ambiente no Windows.

### Execução e resultados
| Comando | Resultado |
|---|---|
| `npm run typecheck` | **OK** (0 erros) |
| `npm run lint:changed` | **0 erros** (21 warnings; 20 pré-existentes, 1 param não usado pré-existente em `handleLinkCode`) |
| `npm run format:check:changed` | **Falha pré-existente de baseline**: arquivos intocados (`messages.ts`, `logger.ts`) também falham — o repo não é prettier-limpo. Reformatar arquivos inteiros criaria diff massivo não relacionado; não feito (ver R5). |
| `npm run docs:check` | **OK** |
| Bots (`whatsappOwnerBot` + `whatsappAi` + `processRole` + `phoneLock`) | **253 passed** |
| Áreas tocadas (appointments/notifyLate/cancelamento, queue, cases, reservations, notifications, admin, health, monitoring, filas) | **verde** nos arquivos dirigidos |
| `vitest run --changed --exclude integration/**` (varredura ampla relacionada) | **4371 passed, 8 failed, 2 skipped** — das 8: 5 eram deste diff (4 lembretes + 1 Windows-path, **corrigidas e re-executadas verdes**: 58 passed nos 3 arquivos) e **3 pré-existentes**, provadas rodando os mesmos specs numa **worktree limpa do HEAD** (`qa-policy`, `ocrBatchFile` 0600, `ServiceRepository` select com `imageUrl`) — arquivos não tocados por este diff. |
| `npm run test:changed` (script) | Inclui `src/tests/integration/**` (36 suites falham por ambiente DB/Redis) — pré-existente; por isso a varredura acima excluiu integração explicitamente. |

### Compatibilidade Windows (correção de scripts)
Os scripts `test`, `test:unit`, `test:changed`, `test:related`, `test:security`, `test:watch`, `test:coverage` e `test:integration` usavam prefixo Unix `NODE_OPTIONS=... vitest`, que **não roda no cmd do Windows** (`'NODE_OPTIONS' não é reconhecido`). Trocados para `node --max-old-space-size=2048 node_modules/vitest/vitest.mjs` (equivalente, portável). `docs:check` segue OK (ele valida nomes/inventário, não os valores).

---

## 3. Arquivos alterados

**Bots (núcleo):** `whatsappOwnerBot/{ownerBotRepository,ownerBotStore,ownerBotService,ownerBotPush,ownerBotPreferences,ownerBotActions,types,dateParser,intentParser}.ts`, `commands/{accountCommands,clientCommands,staffCommands}.ts`; `whatsappAi/{whatsappAiService,whatsappAiRepository,whatsappAiStore,whatsappAiBooking,whatsappAiIntent,whatsappAiController,whatsappAi.types,whatsappAi.routes}.ts`.
**Alertas/envios:** `appointments/services/notifyOwnerCancellation.ts`, `appointments/useCases/{appointmentReminders,appointmentQueries}.ts`, `appointments/useCases/notifyLate/NotifyLateAppointmentsUseCase.ts`, `appointments/useCases/publicManagement/PublicAppointmentManagementUseCase.ts`, `appointments/utils/assertAppointmentBookable.ts`, `appointments/infra/repositories/AppointmentRepository.ts`, `cases/useCases/deadlineAlertUseCases.ts`, `queue/useCases/joinQueue/JoinQueueController.ts`, `queue/services/queueCapacityAlert.ts`, `productReservations/reservationNotify.ts`, `notifications/services/notificationDeliveryService.ts`.
**Infra/filas:** novo `shared/infra/queue/phoneLock.ts` (+spec); `{whatsappWorker,whatsappAiWorker,ownerBotWorker,notificationWorker,emailWorker,outreachWorker,dataImportWorker,dataExportWorker,postBroadcastWorker,workers,redisConnection}.ts`; `shared/config/processRole.ts`; `shared/infra/http/{server,health}.ts`; `shared/services/{evolutionApiService,platformWhatsAppSettings}.ts`; `shared/segments/segmentCache.ts`; `modules/monitoring/monitoringController.ts`; `modules/admin/repositories/AdminWhatsAppQueueGateway.ts`; `modules/admin/useCases/whatsapp/GetWhatsAppOverviewUseCase.ts`.
**Testes:** 11 specs alterados + 2 novos (`whatsappAiStore.spec.ts`, `phoneLock.spec.ts`) + `shared/services/evolutionWebhook.consumers.spec.ts` (Windows).
**Outros:** `package.json` (scripts Windows-only), `prisma/migrations/20261215120000_whatsapp_active_uniques/migration.sql` (novo, não aplicado), este relatório.
**Não tocados de propósito:** untracked pré-existentes `.opencode-wa-task.md`, `docs/architecture/capacidade-producao.md`, `opencode-wa-run.log`.

Total: 67 arquivos, +2229/−269 (inclui testes).

---

## 4. Decisões relevantes

- **Semântica de `alertTypes` vazio = "todos"** (compatibilidade): o default histórico é `[]` com `alertsEnabled: true`; tratar vazio como "nenhum" desligaria alertas de cancelamento/atraso para todos os salões atuais.
- **Push marca só com sucesso total**: falha parcial entre donos reenvia para todos no próximo tick (duplicidade para quem já recebeu é preferível à perda silenciosa do briefing do dia).
- **Mídia do dono usa vínculos brutos**: o caminho de mídia já revalidava com log `BLOCKED` ordenado (comportamento auditado/testado); filtrar antes dele apagaria a trilha de auditoria das recusas.
- **Lock de conversa lança erro** (retry com backoff) em vez de descartar — combinada ao novo begin/release, a mensagem não se perde.
- **Handoff é silencioso por design**: sem resposta do bot; a mensagem fica gravada para o atendente. Timeout de devolução automática **não** foi criado (pedido era explicitude).
- **Migração sem aplicar**: dedupe embutido no SQL torna o índice seguro, mas aplicar em banco é ato separado (e proibido nesta tarefa).

---

## 5. Riscos remanescentes e itens não concluídos

- **R1 — Confirmar≠executar (snapshot):** comandos do dono confirmam com entidades do prompt e re-resolvem alvos na execução (fiado por nome, valores de caixa, toggle de pausa). Não foi implementado snapshot travado com re-prompt em divergência — exige desenho por comando. Mitigação parcial: lock + operationId impedem duplicidade, não divergência temporal.
- **R2 — `operationId` em fluxos legados** é gerado ao entrar em `CONFIRM`; a proteção forte (lock por telefone) é a principal garantia contra concorrência nesses fluxos.
- **R3 — `PROCESS_ROLE` divergente:** `docker-entrypoint.sh` (default `api`, rejeita `all`/maiúsculas) vs resolvedores TS (`all`). Sem tocar entrypoint/infra nesta tarefa. Recomendado alinhar default e normalização antes de qualquer split de deploys; enquanto isso, `all` num único processo (Render) é o caminho suportado.
- **R4 — Estado vivo de instâncias Evolution** continua sob demanda (só quando admin abre a tela ou envio falha); probe agendado com alerta em transição não implementado.
- **R5 — Formatação:** `format:check:changed` já falhava na baseline (arquivos intocados inclusos). Recomenda-se uma passada dedicada de prettier em PR próprio, não misturada a esta.
- **R6 — 3 falhas pré-existentes** (provadas no HEAD): `scripts/posts/qa-policy.spec.ts`, `ocrBatchFile.spec.ts` (permissão 0600 no Windows), `ServiceRepository.spec.ts` (select com `imageUrl`). Fora do escopo; não pioraram.
- **R7 — Resposta do bot do dono engole falha de envio** (`reply()` loga warn e segue): com begin/complete, a mensagem é marcada concluída mesmo se a Evolution recusar a resposta (a ação já foi aplicada e auditada; o dono pode repetir o pedido). Relançar nesse ponto reexecutaria comandos — mantido o comportamento, registrado como decisão.
- **R8 — Proxies legados de Worker** (`export const whatsappWorker = new Proxy(...)` etc.) ainda podem subir worker fora dos gates `ensure/start` se algum código acessar propriedade fora dos caminhos atuais. Não há chamador assim hoje (só `start/ensure/stop`); deletar os proxies é limpeza futura.
- **R9 — Migration 20261215120000** precisa de `migrate status`/diff prévio em cada ambiente e validação do dedupe em produção (revogação de vínculos duplicados e fechamento de conversas ACTIVE duplicadas são destrutivos por desenho — conferir contagens antes).

---

## 6. Sugestão de verificação do agente principal

1. `git diff` focado em `ownerBotService.ts` (rework de entrada), `whatsappAiService.ts` (handoff/seleção) e `server.ts` (sinais/crons).
2. Confirmar que `BOT_WORKER_CONCURRENCY` pretendido no Render Free (sugerido 1–2 em papel `all`) — hoje default 5 se a env não existir.
3. Decidir sobre a migration (aplicar com pre-flight ou adiar) e sobre R3 (entrypoint) antes do deploy.

OPENCODE_REVIEW_REQUESTED
