# Regras de negócio — Backend

Invariantes confirmadas no código/testes. Divergências com regra de produto aprovada → pendência documental (não alterar comportamento só por doc).

## Trial e assinatura

- Extensão administrativa: `POST /admin/accounts/:id/extend-trial` aceita 1–90 dias
  e motivo obrigatório para assinaturas `TRIALING`. Soma ao maior prazo entre o
  calendário gratuito, o `endDate` vigente e o momento atual. Atualização, auditoria
  e notificação são transacionais; o cache de acesso é invalidado após o commit.
  O acesso e o resumo do admin respeitam o prazo estendido, sem converter em plano pago.

- `TRIAL_DAYS = 30` em `shared/constants/subscription.ts`.
- Trial calendário **≠** inadimplência: não bloquear CPF só porque o trial acabou.
- Status bloqueados nas APIs operacionais: trial expirado sem assinatura válida, ou `PAST_DUE` / `CANCELED` / `UNPAID` → tipicamente **402** `SUBSCRIPTION_REQUIRED`.
- Inadimplência real pode levar a `BlockedEntity` / **403** `CPF_BLOCKED`.
- Pagamento aprovado (webhook) → desbloqueio + assinatura `ACTIVE`.
- `MASTER_ADMIN` isento de `checkSubscription`.
- Dashboard/insights: `checkDashboardAccess` / **403** `DASHBOARD_REQUIRED` no plano sem dashboard (exceto trial Pro).
- Cortesia administrativa: concessão separada da `Subscription`, sem fatura ou cobrança; libera as capacidades do plano escolhido até revogação. A revogação restaura o acesso determinado pela assinatura/trial preexistente, ou bloqueia se não havia acesso. Checkout e cobrança de trial não podem iniciar enquanto a concessão estiver ativa; concessão/revogação são auditadas e invalidam o cache.

## Tenant, permissões, RLS

- Tenant = `Barbershop`.
- `authorize(roles)` + permissões de employee onde aplicável.
- `setRlsContext` para isolamento; não assumir que todo endpoint já aplica RLS — verificar rota.

## Tráfego anônimo do site

- O beacon `POST /api/ping` é **desligado por padrão** (`TRAFFIC_BEACON_ENABLED=false`). Desligado, responde **204** e não toca em contador/Redis.
- Toda resposta do beacon é **204**, inclusive body inválido, bot, DNT/GPC, prefetch, origem não permitida, excesso de cota ou Redis indisponível. Uma origem fora da allowlist nunca vira 403 no ingestion.
- O path só é classificado em área (`public_site`, `salon_public`, `logged_area`); query, fragment, token, `manageToken` e IDs de rota **nunca** são persistidos ou logados. O padrão privado literal `/agendamento/:token` é reconhecido como página pública de salão sem admitir `/agendamento/*` arbitrário. O referrer pode chegar como hostname puro (contrato atual do front) ou URL absoluta legada; em ambos os casos só o **host** é guardado.
- IP e user-agent nunca são gravados no PostgreSQL. A identidade anônima é um HMAC diário no Redis, com salt aleatório e TTL curto; o salt do rate limit por IP é **diário e compartilhado no Redis**, separado do salt de visitante, para que todas as réplicas apliquem a mesma quota.
- Bots/headless, prefetch/prerender (inclusive `Purpose: prerender` isolado), `DNT: 1`, `Sec-GPC: 1` e o painel `/master` são descartados antes de qualquer escrita.
- O serializer de logs do Fastify reduz `POST /api/ping` ao método: URL, host, IP e porta do beacon não são registrados. O contrato OpenAPI declara `204` e `text/plain`.
- O contador por IP usa o `request.ip` já resolvido pelo Fastify. Em produção atrás de proxy, `TRUST_PROXY` deve ser o número correto de hops/CIDRs: com hops incorretos, todos os clientes compartilham a identidade/cota do proxy.
- A consolidação horária usa `GREATEST(valor_persistido, valor_redis)` para o dia anterior e o dia corrente parcial: o banco nunca regride após reset do Redis. A primeira regressão observada no dia incrementa `lostUpdates`, expondo a perda; indisponibilidade do Redis no request path também aparece em `redisUnavailableDrops`. O relatório `area=all` usa a linha agregada global (visitantes/sessões distintos entre áreas); o breakdown continua usando as linhas locais, e a métrica de regressão é escopada à linha consultada.
- O relatório aceita âncoras históricas somente em `period=day&date=YYYY-MM-DD` ou `period=month&month=YYYY-MM`; elas são mutuamente exclusivas e não podem selecionar datas/meses futuros. Um dia selecionado compara com o dia anterior; um mês histórico completo compara com o mês anterior completo, enquanto o mês corrente compara até o dia correspondente do mês anterior.
- “Usuários logados (distintos)” é o número real de `userId` distintos com atividade no período. `user_activity_daily` tem chave `(day, userId)`, sem `barbershopId`; login/Google login/refresh usam `SET NX` para no máximo um upsert por usuário/dia. Falhas de Redis ou PostgreSQL nessa telemetria são best-effort: a autenticação continua, o warning não contém PII e o dia ausente pode ser reparado pelo job idempotente de backfill.
- Relatório e CSV exigem `MASTER_ADMIN` + `internal:traffic:read`. Lista de permissões vazia preserva o acesso default dos admins internos existentes; `internal:all` também concede acesso.

## Imagens & página pública (Cloudinary)

- **Todo upload de imagem é Cloudinary** via DI token `ImageStorageProvider` (logo, capa, avatar, produtos, posts/mídia); token legado `StorageProvider` (GCS→Cloudinary) só cobre **deletes de objects antigos** e vídeo legado. Env obrigatória: `CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET` (sem ela, upload → 503).
- Arte de posts (`FeedPost`): a data-URL gerada **no ato de salvar/publicar/editar** vira asset na pasta `posts-art` (`posts/services/postImageStorageService.ts`); `imageUrl` grava a URL pública e `imageAssetName` o `public_id` (NULL = legado base64/URL externa, sem asset a destruir). Falha de upload → 502 "tente de novo" (**nunca** regrava base64 no banco); gravação falha após upload → `destroy` do asset novo (compensação); update com arte nova → grava a nova e destrói a anterior; deletar post → destrói o asset (best-effort). Prévia (`POST /posts/designs/preview`) **nunca** sobe. **Formato da arte (decisão registrada):** camada de foto presente (upload **ou** stock ilustrativo) → **JPEG q90 4:4:4**; sem nenhuma camada de foto → **PNG** otimizado; prévia do editor → **JPEG** ~q78/540px — a escolha é automática no motor (`RenderSpec.output` omitido = auto; `preview: true` = prévia). O broadcast WhatsApp baixa a URL hospedada e enfileira base64 cru (falha de download → broadcast abortado com warn).
- Spec única de imagens em `shared/constants/imageSpecs.ts` (espelhada no front por `npm run theme:mirror`/`theme:check`): **capa aceita QUALQUER medida/proporção** (1920×1080 16:9 é só recomendação de UI — o recorte `c_fill,ar_16:9` e o ponto focal `coverFocalX/Y` são aplicados na entrega pelo helper único `frontend/src/shared/coverImage.ts`, com `coverWidth/coverHeight` do back evitando ampliação; ideal ≤2× da maior dimensão) e logo 1:1 exata (recomendado 512×512, mín. 400×400); JPEG/PNG/WebP. **Peso validado no back ANTES do decode** (`validateAndNormalizeImage` → 413: capa ≤5 MB, logo ≤2 MB via `maxBytes`) e teto de 5 MB no multipart global (rotas de vídeo/mídia sobrescrevem por chamada). Validação em 3 camadas: front (instantânea: tipo sempre; dimensões/proporção só do logo), back (`validateAndNormalizeImage` com sharp: peso, magic bytes, dimensões/proporção apenas do logo, EXIF removido) e Cloudinary.
- Upload direto assinado de imagem: `POST /barbershops/:id/uploads/sign` `{kind: cover|logo}` → back assina params (public_id determinístico, overwrite/invalidate, allowed_formats) e o cliente envia FormData direto ao Cloudinary com progresso/cancelamento; depois `POST /barbershops/:id/page-theme/cover/confirm` `{publicId, version}` → back consulta `cloudinary.api.resource` (autoridade: pasta do tenant, formato, version — dimensões livres) e, se o asset estiver fora do padrão, `destroy` + 400; grava `coverWidth/coverHeight` (original) preservando o focal atual. Rota multipart legada de capa mantida como fallback (sem limites de tamanho).
- `public_id` determinístico e sobrescrito: `agendaja/{barbershopId}/logo/logo` e `agendaja/{barbershopId}/cover/cover` (`overwrite` + `invalidate`); falha de DB após upload apaga o asset (sem órfão). Deletes roteiam pela origem (`shared/utils/imageAssetDeletion.ts`): URL/publicId do Cloudinary → `ImageStorageProvider`; URL do GCS legado → `StorageProvider`.
- Migração sob demanda de imagens GCS → Cloudinary: `npm run images:migrate-cloudinary` (dry-run; `--apply [--barbershop=<uuid>] [--limit=N] [--delete-source]`).
- Tema da página pública (`BarbershopPageTheme`, 1:1): cores hex + radius + botão + overlay 0–80 + capa (`coverFocalX/Y` 0–100, padrão 50/50 — aceito no `PUT`; `coverWidth/Height` só do servidor); **contraste WCAG AA do texto validado no back por variante** (escura sempre; clara quando materializada — par de texto reprovado → 400 com o nome da variante). O foreground do botão/destaque escolhe entre preto e branco pelo maior contraste (≥4.5:1 para qualquer hex válido). O destaque contra fundo/cartão abaixo de 3:1 é aceito: o front mostra aviso não bloqueante e aplica fallback legível no estado ativo. `mode` (`AUTO|LIGHT|DARK`) + `darkColors`/`lightColors` (JSON), colunas planas = espelho legado do `darkColors` (linha sem JSON volta às planas); `PUT` exige OWNER do tenant (ou MASTER_ADMIN); rotas de upload/tema com rate limit próprio.
- Cartão OG da página pública: `GET /barbershops/:id/page-theme/og-image` gera PNG 1200×630 (cores do tema + nome do salão via sharp/SVG; fonte `font-noto-sans` no Dockerfile), cache 1h.

## Galeria do perfil (área Publicações)

- **Upload sempre grava `inGallery: true`** (o campo multipart `inGallery` é ignorado): toda foto enviada pelo painel entra na área **Publicações** do perfil público.
- Limite de `GALLERY_MAX_PHOTOS = 30` (`PostMediaController`): a verificação roda **antes** do envio ao Cloudinary → **400** "Sua galeria já tem 30 fotos. Remova uma foto para enviar outra." (nada é enviado ao storage, sem arquivo órfão).
- `GET /posts/media?barbershopId=…&inGallery=true` lista a galeria respeitando o tenant (`ensureTenant` → 403 para outro salão); a rota pública `GET /social/:salonId/gallery` devolve `inGallery: true` em `createdAt DESC` (`take: 30`). O feed público (`GET /feed`) também devolve `primaryMediaId`/`secondaryMediaId`, para o perfil unificado deduplicar a mesma mídia por identificador e por URL.
- Excluir foto de galeria funciona normalmente: o bloqueio 409 ("remova a imagem dos rascunhos ou posts agendados") só vale para foto **fora** da galeria (`inGallery=false`) em uso por rascunho/post agendado — foto de galeria é excluída normalmente (o registro some e ela sai da galeria do perfil).
- Coluna `post_media.inGallery` com **default `true`** (migration `20261027000000_post_media_gallery_default`) + backfill que promove as fotos **mais recentes** de cada salão até completar 30, **sem rebaixar** foto já publicada e **sem ultrapassar** o limite.

## Posts do feed — agendamento fora da UI

- O frontend não tem mais UI de agendamento: `PostsManager` só expõe as sub-abas **Publicados** e **Rascunhos**, e `PostEditor` só salva rascunho (`create/update` com `status: 'draft'`) ou publica (`POST /posts/:id/publish`). Não há botão/fluxo de "Agendar publicação" nem "Cancelar agendamento".
- Migration de dados `20261028140000_posts_scheduled_to_draft`: converte `FeedPost` de `SCHEDULED` → `DRAFT` e zera `scheduledFor` (posts legados senão ficariam invisíveis na UI). Idempotente; nenhum DDL — enum `FeedPostStatus.SCHEDULED`, coluna `scheduledFor` e rotas legadas permanecem.
- Rotas mantidas por compatibilidade (sem consumidores no front): `POST /posts/:id/schedule`, `POST /posts/:id/cancel-schedule`, `GET /posts/scheduled` (`staffGuard`). O `createPostSchema` continua aceitando `scheduledFor` (futuro → agenda), e o cron `postPublisher` mantém o bloco que publica `SCHEDULED` vencidos — legado/inerte sem chamadas de agendamento, mas remoção exige decisão explícita do produto.
- Editor: validar que a API deixa um rascunho incompleto salvar (por design — rascunho é livre, sem título/CTA inventados) e que publicar um post legado exige as fotos do modelo legado (`LEGACY_REQUIRED_MEDIA`); o modelo de lista de preços não existe mais, então nenhum item de preço é exigido.

## Redes sociais do perfil (barbershops.socialLinks)

- O dono cadastra até 5 redes (Instagram, TikTok, X, YouTube, Facebook) via `PATCH|PUT /barbershops/:id` (corpo `socialLinks`, mapa rede → URL; OWNER/MASTER_ADMIN + tenant via `assertShopAccess`). A resposta pública `GET /barbershops/:id` (e a lista) devolve o mapa ordenado pelas redes conhecidas.
- Persistência: coluna JSONB `barbershops.socialLinks` (migration `20261028120000_barbershop_social_links`; sem backfill, NULL = nenhuma rede). JSON em vez de tabela nova: herda a RLS/tenant já existente da tabela `barbershops` e segue o padrão de `pageTheme`/`designOptions`.
- Normalização por rede (`modules/barbershops/utils/socialLinks.ts`): aceita `@usuario`, `usuario`, `rede.com/usuario`, URL com/sem `https://`; `http://` vira `https://`; `twitter.com` vira `x.com`; YouTube aceita `@handle` e `/channel|c|user/` (mantém o path do canal); Facebook recusa `profile.php`. Hosts fora da allowlist da rede (inclusive IPs, localhost, `javascript:`, `data:`, porta não padrão) são recusados com mensagem PT-BR no padrão "O link do Instagram precisa ser de instagram.com".
- Entrada vazia remove a rede; mapa final vazio grava `null`; chave desconhecida gera erro claro ("Rede social desconhecida: kwai."). Validação roda no schema Zod (`updateBarbershopSchema`), com path do issue em `socialLinks.<rede>`.
- Saída: `orderSocialLinks` no repositório filtra só redes conhecidas/strings não vazias e ordena — perfil sem redes não renderiza nada (sem espaço vazio).

## Segmentos (gate por segmento)

- A configuração de cada segmento vive em `src/shared/segments/index.ts` (`SEGMENT_CONFIGS`); o front espelha em `frontend/src/shared/segments/segmentConfigs.ts` e a paridade é conferida por `npm run segments:parity` (back) + `src/shared/segments/segmentParity.test.ts` (front).
- Regra do repositório: **nenhum `if (segment === ...)` espalhado**. Quem precisa de comportamento novo por segmento acrescenta entrada em `SEGMENT_GATE_CONFIG` (backend e front), no perfil do bot (`shared/segments`/`segmentProfiles.ts`) ou na regra de publicidade (`shared/segments/advertising.ts`).
- Gate do segmento (`shared/segments/segmentGate.ts`): oculta abas/módulos e nega o endpoint dedicado com **403** `SEGMENT_FEATURE_UNAVAILABLE`. `LAW_FIRM` (advocacia) esconde produtos, equipamento, comissões e gorjeta — o repository é honorários.
- `publicBookable` (`Service`): serviço agendável pelo cliente na agenda pública. Default **true**; serviço interno (audiência, diligência) fica `false` e não aparece nem pode ser agendado pelo público (`SERVICE_NOT_PUBLICLY_BOOKABLE`, 400). A rota `GET /services` é pública com `authenticateOptional`: anônimo vê só os públicos, staff do salão (token) vê todos (`includeInternal`).
- Ficha auxiliar do cliente por segmento (`auxiliaryProfile`): `pet` (petshop/veterinária), `vehicle` (lava jato/oficina), `case` (advocacia). Em advocacia a ficha é **caso/processo**: apelido, área de atuação e número do processo — sempre restritos à equipe.
- Sigilo: área de atuação, número de processo e apelido de caso **não** aparecem em mensagem ao cliente, no perfil público nem no assistente do dono (`stripCaseData` no bot).
- Cadastro: `seedBarbershopDefaults` aplica catálogo, preset de horário, modo de atendimento e preferências **por segmento**; onboarding usa o vocabulário do segmento (`shopNoun`, `service`, `servicePlural`).
- Troca de segmento pelo master (`PATCH /admin/barbershops/:id/segment`, permissão `ACCOUNTS_MANAGE`): exige motivo (10–500), recusa o mesmo segmento (409), detecta dados incompatíveis (`Product`, `Equipment`, `CommissionEntry`, `CashMovement` de gorjeta, `SalonClient`) e responde 409 `SEGMENT_CHANGE_REQUIRES_CONFIRMATION` com `{ requiresConfirmation, conflicts, impact }`; só aplica com `confirm: true`. Limpa `businessSegmentOther` fora de `OTHER`, zera `targetAudience` quando o novo segmento não o usa e registra `AuditLog` `ACCOUNT_CHANGE_SEGMENT` com before/after, impacto e conflitos.
- Impacto da troca vem de `shared/segments/segmentImpact.ts` (`diffSegmentImpact`): módulos/abas ocultados ou liberados, features perdidas/ganhas e mudança de publicidade — a mesma fonte usada pela prévia do front.

### Feature por segmento (`features`)

- Segmentos podem declarar **features** opcionais em `SEGMENT_CONFIGS` (`features?: SegmentFeature[]`), espelhadas no front (`frontend/src/shared/segments/segmentConfigs.ts`) e conferidas pela paridade (`segmentParity.json`).
- `caseManagement` (gestão de processos) existe só no `LAW_FIRM`: habilita a aba "Processos" no painel (`TabDef.segmentFeature`) e as rotas `/cases*` na API (`segmentFeatureGuard`, 403 `SEGMENT_FEATURE_UNAVAILABLE`). Não há `if (segment === ...)` espalhado: quem precisa de nova feature declara no segmento.

### Gestão de processos (escritório)

- Dados **internos do escritório**: caso, tarefas, prazos, andamentos e documentos nunca aparecem para o cliente, no perfil público nem em mensagem do assistente.
- Prazo em dias úteis: contagem ignora fins de semana, feriados nacionais (BR) e feriados/suspensões cadastrados pelo escritório (`shared/utils/businessDays.ts` + `OfficeHoliday`). Enviar `businessDays` calcula a data; enviar `dueDate` fixa a data.
- Dias restantes (`daysRemaining`) são calculados em dias úteis: negativo = atraso. O prazo não é "cumprido" sozinho: o usuário marca (`FULFILLED`).
- Fechar/arquivar um caso carimba `closedAt` (`ClientCaseRepository`).
- Financeiro do caso: honorários vêm dos atendimentos concluídos vinculados ao caso (`Appointment.caseId`) e o saldo em aberto do cliente (fiado). Valor da causa (`claimedAmount`) e valor obtido (`awardedAmount`) são dados do processo, não do faturamento.
- Relatório por área de atuação (`GET /cases/reports/practice-areas`) agrega processos, valores da causa e honorários por área.
- **Contratos e assinaturas**: o documento do contrato é interno; a assinatura acontece em página pública por **token** (`/assinar/:token`). O token é a credencial. O status do contrato é recalculado pelas assinaturas (todas → `SIGNED`, algumas → `PARTIALLY_SIGNED`). Enviar para assinatura exige ao menos um signatário.
- **Assinatura não expõe o processo**: a página pública de assinatura devolve só título, tipo, conteúdo e nome do signatário — nunca número de processo, apelido interno, tribunal ou dados do cliente.
- **Timesheet**: o valor da hora é **derivado** (`minutos/60 × valor/hora`); o escritório lança horas, nunca o total. Lançamento pode ser marcado como "faturado" (não pode ser faturado duas vezes).
- **Honorário de êxito**: percentual sobre o `awardedAmount` do caso; o valor é recalculado pelo sistema (`baseAmount × percent`), com parcelamento e situação própria (`PENDING`/`INVOICED`/`PAID`/`CANCELED`).
- **Digestão de intimações**: o sistema detecta o número CNJ no texto e **sugere** o tipo do andamento; a triagem é humana (vincular/ignorar). O conteúdo da intimação nunca vai para o cliente nem para o assistente.
- **Número CNJ**: segmento do tribunal (TR) aceito em letras **e** dígitos (`8.SP` e `8.26`, formato oficial). Normalizado para o canônico.
- **NFS-e**: emissão manual funciona sem credenciais (número digitado); NFE.io e Focus NFe exigem token na env e falham com mensagem clara quando ausentes (nunca em silêncio).
- **Alertas de prazo**: cron diário (08:00 BRT) avisa o dono por WhatsApp quando o prazo vence em até 3 dias úteis ou já venceu. Deduplicação por (prazo, destinatário, tipo, canal, dia) — índice único, varredura idempotente. Alerta é operacional interno: não passa pelo gate de publicidade.
- **Portal do cliente**: o caso só aparece se `shareWithClient` estiver ligado (alternável pelo escritório) e apenas os andamentos com `visibleToClient` são expostos. Nunca saem número de processo, apelido interno, parte adversária, tribunal ou observações. O portal enxerga os casos pela **identidade do cliente** (`ClientSalonLink` confirmado): sem vínculo confirmado, nada aparece.
- **Transferência entre unidades**: só para unidade **irmã** (mesma `Organization`); a unidade de destino aceita e, ao aceitar, o caso e tudo que é vinculado (tarefas, prazos, andamentos, documentos, contratos, assinaturas, horas, honorários, intimações, NFS-e) muda de `barbershopId` em uma transação.

### Restrição de publicidade (`advertisingRestricted`)

- Declaração única no segmento (`advertisingRestricted: true` no `LAW_FIRM`) + helper `shared/segments/advertising.ts`. Não é regra da advocacia escrita em vários arquivos: é uma feature genérica por segmento.
- Desliga: campanhas/mensagens em massa do assistente, pedido de avaliação e nota/reputação públicas, NPS, indicações (o código nem é gerado no cadastro), fidelidade (nasce inativa) e preços públicos no perfil/agenda.
- Não desliga: a consulta interna do dono ("quem não vem há X dias") — é lista para o dono, não disparo ao cliente; agenda, clientes, honorários e financeiro continuam.
- APIs: middleware `advertisingGuard` (403 `ADVERTISING_FEATURE_UNAVAILABLE`) em referrals e loyalty; NPS nega em `assertShopEligible`; `reviewInvitationService` não cria convite, não expõe resumo público e recusa envio de link antigo; `notificationDeliveryService` marca `ADVERTISING_RESTRICTED` nas notificações promocionais.
## Posts (formato da arte)

- **Design v3 sempre disponível:** catálogo, prévia, create e update visual usam o motor v3; não existe flag global, allowlist de salão nem estado "desligado". As 92 famílias `draft` continuam ocultas no catálogo e na miniatura até revisão visual/editorial humana.
- **Gerador legado removido (2026-11-28):** as 5 rotas `GET /posts/templates`, `GET /posts/templates/:key/preview`, `GET /posts/palettes`, `GET /posts/preview` e `POST /posts/generate` não existem mais (404), junto com o renderer SVG v1, o catálogo de templates/paletas e a IA de posts. A arte nova é sempre Design v3.
- **Campos legados recusados:** `templateKey`, `paletteKey`, `designOptions` e `priceSplit` são rejeitados com **400** em create e update (hook `preValidation` antes do AJV → `AppError` no controller antes do Zod → `z.never().optional()` no schema). O frontend Design v3 não os envia. Os campos legados **somente-leitura** (`title`/`ctaText`) continuam aceitos e gravados como o dono enviou; quando vazios, a leitura pública deriva o fallback de `designContent.headline`/`designContent.cta` sem gravar de volta.
- **Formato padrão legado:** para uma arte nova sem `format`, o backend usa `portrait` no Design v3; `format` explícito sempre vence. O modelo especial de tabela de preços foi removido do catálogo e não pode ser criado.
- **Posts antigos:** listagem e ações preservam a linha e a arte persistidas. A resposta acrescenta uma visão sintética `designKey`/`designVersion` de uma família `active` do segmento e normaliza `title`, `ctaText`, foco e `designOptions.priceSplit` para `designContent`. Conteúdo Design v3 já persistido tem precedência; campos legados preenchem somente lacunas e textos acima do limite canônico são truncados. Se a `designKey` salva tiver saído do catálogo, leitura e update visual usam a família `active` padrão do segmento; chave explicitamente inexistente, draft ou fora do segmento continua em 400. A migração para Design v3 é persistida somente quando o dono salva pelo editor novo; não há backfill destrutivo nem remoção de coluna legada.
- **Colunas Prisma legadas permanecem:** `templateKey`, `paletteKey` e `designOptions` continuam no schema (sem migration `DROP`). Novos posts gravam `templateKey: "agenda-aberta"`, `paletteKey: "brand"` e `designOptions: Prisma.JsonNull` (valores compatíveis), sem aceitar entradas legadas do cliente.
- **Mídia de posts legados:** o requisito histórico sobrevive sem o catálogo, via mapa mínimo `LEGACY_REQUIRED_MEDIA` (`antes-depois`: 2; `transformacao`, `profissional-destaque`, `editorial-minimalista`: 1; qualquer outra chave, inclusive `price-split`: 0). Vale na publicação; posts novos seguem o catálogo vigente.
- **Previa e arte final:** devem sair no mesmo formato. O `format` enviado pelo editor v3 é preservado na coluna do post e usado no mesmo render que materializa a arte; a prévia vem de `POST /posts/designs/preview` (o preview SVG legado não existe mais).
- **Auto-post factual (cadastro real):** o cron de abertura publica o horário **real** de abertura do dia (`Hoje abrimos às HH:MM.`) mais os **serviços ativos cadastrados** (nome + preço real, no máximo 8 — o mesmo teto do `designContent`, na ordem do cadastro: nome ascendente, igual à listagem de serviços do salão). Salão fechado ou sem horário no dia **não gera post**. Serviço sem preço (0/null) aparece **sem preço** — nunca "R$ 0" nem "sob consulta". Sem serviços ativos, o post sai só com a headline: **sem bloco de serviços e sem espaço reservado**. Em `LAW_FIRM` (e qualquer segmento com `advertisingRestricted`), só os **nomes** dos serviços entram — sem preço, sem promoção, sem validade e sem CTA. O cron nunca inventa CTA ("Vem pra cá!", "Entrar na fila"), promoção, combo, validade nem preço padrão.
- `PATCH /api/posts/media/:id` (toggle) continua na API, mas o front não usa mais (não há escolha de galeria na UI).

## Fila / agenda / híbrido

- Modos de operação do salão restringem join/booking (`shopOpenState`, WhatsApp obrigatório em alguns fluxos).
- Fila pública vs staff mascarada conforme auth.

## Combos e Promoções (ver `docs/COMBOS_PROMOCOES.md`)

- **Preço é sempre do servidor**: o cliente manda **só ids** (`serviceId`, `comboId`, `couponCode`) — nunca preço. Cadastro de combo e de item de combo aceitam apenas ids (`originalPrice`/`discountedPrice` são calculados no servidor e reprecificados quando a lista de serviços muda).
- **Empilhamento**: por padrão **não empilha** (vale a melhor oferta, maior desconto em R$); `stackable` soma entre si sobre o saldo restante; teto = preço de tabela, piso = R$ 0; `soma(linhas) == total` sempre.
- **Combo + promoção**: a promoção só alcança o combo com escopo `COMBOS` (alvo = id do combo) ou `ALL`; escopo `SERVICES`/`CATEGORIES` → motivo `NOT_APPLICABLE_TO_COMBO`.
- **Combo**: 2+ serviços ativos do mesmo salão; preço fixo **ou** desconto % (o % tem precedência); validade e duração opcionais (duração = soma das durações); profissionais elegíveis = **interseção** de quem atende todos os serviços (senão **400 `COMBO_STAFF_NOT_ELIGIBLE`**); rateio do preço final proporcional ao **preço de tabela** (resíduo de centavos no componente de maior preço).
- **Promoções** moram na tabela `vouchers` (modelo `Voucher` estendido; `code` opcional — sem código é promoção automática). Estados `DRAFT`/`ACTIVE`/`PAUSED`; condições: validade, dia da semana, janela de horário, canal, profissionais, "primeiro agendamento", `maxUses` e `perClientLimit`.
- **Consumo atômico**: 1ª passagem sem lock → `SELECT … FOR UPDATE` nas linhas `vouchers` → 2ª passagem com os contadores travados → `voucher_usages` + `used_count` com guarda. Promoção que cai na 2ª passagem → **409 `PROMOTION_LIMIT_REACHED`**.
- **Cupom explícito nunca é descartado em silêncio**: se o cliente informou `couponCode` e a promoção não entrou no cálculo, a reserva é **recusada** (`EXHAUSTED`/`CLIENT_LIMIT` → 409; demais → 400). A cotação (`POST /barbershops/:id/offers/quote`) e a validação de cupom **não** recusam — devolvem o motivo para a UI avisar antes de reservar.
- **Devolução**: cancelamento e no-show marcam `voucher_usages.cancelled_at` e decrementam `used_count` (o limite volta a valer, o histórico fica). O cancelamento grava `status=CANCELLED`, devolve o pacote e devolve as promoções **numa única transação** (`AppointmentCancellationRepository`).
- **Snapshot imutável**: `appointments` grava `listPrice`/`discountAmount`/`totalPrice`/`comboId`/`comboName`/`promotionId`/`promotionName`/`promotionCode`/`promotionRule`/`pricingSnapshot` e as linhas em `appointment_items` (`SERVICE` | `COMBO` | `COMPONENT`). Editar/remarcar **não** recalcula o preço. `appointments.serviceId` = primeiro componente do combo (por `sortOrder`).
- **Fila/walk-in**: `QueueItem` é de serviço único — **combos não são selecionáveis**; promoções por serviço/categoria são aplicadas na conclusão, com preço **recalculado no servidor** (o `finalPrice` do cliente é ignorado quando há promoção). Divergência documentada.
- **Segmento `advertisingRestricted` (LAW_FIRM)**: combos/promoções **indisponíveis** — API **403 `OFFERS_NOT_AVAILABLE`**, UI oculta a aba (sem chamada de rede).
- **Permissões**: combos e promoções são do dono (`MASTER_ADMIN`/`OWNER`); não há permissão nova.
- **Posts**: `GET /api/posts/design-sources` só existe com `POSTS_ENABLED` ligado (desligado → **404 `POSTS_DISABLED`**) e não devolve combos/promoções em segmento restrito.

## Pacotes

- Receita na venda do pacote (`pricePaid`); consumo/agenda debita sessão; cancelamento `CONFIRMED` restaura crédito (ver `packages.spec.ts`).

## Fiado / despesas / comissões

- Fiado com pagamentos parciais; validação de telefone/valores nos schemas.
- Comissões: módulo dedicado + testes de validação — confirmar regras ao alterar fechamento.

## Produtos / estoque / retail

- Estoque insuficiente → erro de negócio (`INSUFFICIENT_STOCK`), não 500 genérico.
- SKU/barcode únicos por tenant (índices parciais + asserts).
- Venda/estorno: idempotência e prevenção de duplicidade financeira (serviços de idempotency / refunds).
- Resumos financeiros de produtos devem **liquidar estornos** (net), não só bruto.
- `DELETE /products/:id` só apaga produto **sem histórico** (`stock_movements`, `inventory_receipt_items`, `retail_sale_lines`, `retail_sale_refund_lines`) e sem reserva `RESERVED` vigente; caso contrário 409 `PRODUCT_HAS_HISTORY` / `PRODUCT_HAS_OPEN_RESERVATIONS` (recomendação: Inativar). Reservas finalizadas caem em cascata. Checagem e delete rodam **fora** de `prisma.$transaction` (mesmo motivo do P2028 da extensão de RLS).

### Reserva de produto (público → painel)

- A reserva **não decrementa** `stockQty`. Disponível = `stockQty − Σ(reservas `RESERVED` com `expiresAt > now`)`, recalculado a cada leitura (não existe cron de expiração).
- `trackStock = false` → sempre disponível (`available: null` no DTO público).
- Máximo de **3 reservas abertas** por WhatsApp no mesmo salão (`RESERVATION_LIMIT_REACHED`, 409); `quantity` 1..10; WhatsApp só dígitos (10–11, mesmo `phoneBR` da agenda).
- `unitPrice` é congelado no ato da reserva; status final (`PICKED_UP`/`CANCELED`) é imutável (409 `RESERVATION_FINALIZED`).
- Prazo de retenção via env `PRODUCT_RESERVATION_RETENTION_HOURS` (padrão 48h).
- DTO público expõe apenas `id, name, description, imageUrl, price, unitLabel, category, available` — custo/SKU/código/lote ficam no painel autenticado.
- Criar reserva usa transação com `SELECT … FOR UPDATE` **em SQL puro**: a extensão de RLS (`libs/prismaExtensions.ts`) roteia operações de modelo para outra conexão do pool e quebraria a atomicidade (deadlock/P2028).
- `PICKED_UP` **não** baixa `stockQty`: a reserva sai da soma de `RESERVED`, então a unidade volta a aparecer como disponível até o dono registrar a venda na aba Vendas (baixa automática fora de escopo).
- `GET /products` devolve `reservedQty` (só vigentes) e `availableQty` (`null` quando `trackStock = false`). `reservations[]` com `customerName`/`whatsapp` só vai para OWNER/MASTER_ADMIN ou quem tem `PRODUCTS_VIEW` / `PRODUCTS_MANAGE` / `RETAIL_SELL` (`permissions.canSeeReservationCustomer`); permissão só de `INVENTORY_MANAGE` recebe apenas os totais.
- Criar reserva **avisa o dono do salão** (nunca o cliente), fire-and-forget em `productReservations/reservationNotify.ts`: WhatsApp Evolution + e-mail `product_reservation_alert` (categoria `OPERATION`), um `try/catch` por canal e dedup `product-reservation:{id}:{whatsapp|email}` — falha de notificação não atrasa nem derruba a reserva (201 continua 201).

## Assistente no WhatsApp (dono)

- O assistente conversa com o **dono** (não com o cliente final) e executa os **mesmos use cases do app** — nunca escreve direto no banco.
- O bot usa **sempre a instância da plataforma** (`EVOLUTION_INSTANCE_NAME`, via `{ platform: true }`); instâncias `shop-*` não recebem nem enviam mensagens do assistente.
- Vínculo: código de 6 caracteres, **10 minutos**, **uso único**, máximo de **5 tentativas**; o banco guarda só o **HMAC** do código (`owner_bot_link_codes.codeHash`) e a comparação é em tempo constante.
- O número que escreve tem que ser **o telefone cadastrado no estabelecimento** (`Barbershop.whatsapp` normalizado). `User` não tem telefone — o telefone do dono é o do salão.
- Um número pertence a um dono: ao vincular, vínculos ativos do mesmo número ligados a **outros** donos são revogados. O mesmo dono pode ter várias unidades (contexto de unidade ativa + "trocar de unidade").
- Idempotência da entrada: `key.id` da Evolution vira chave no Redis (`ownerbot:msg:{id}`, 24h); o estado da conversa vive no Redis (15 min). Número **não vinculado** responde no máximo uma vez a cada 10 minutos.
- Ação sensível (agendar, cancelar, remarcar, check-in, encerrar, falta, encaixe, desvincular) **sempre pede confirmação** ("1-Sim 2-Não"). Resposta em texto numerado, sem IA.
- Assinatura sem acesso (trial expirado / plano inativo) **bloqueia** as ações do assistente.
- **NFS-e pelo assistente** (`invoice.*`, categoria FINANCEIRO): `list`/`status` são leitura; `reissue`/`resend` pedem `1-Sim`; `issue` e `cancel` são atos fiscais e exigem digitar **CONFIRMAR**. A emissão é sempre **consumidor final** (sem CPF/CNPJ), com **um item** de valor igual ao cobrado no atendimento; **combo, fiado e pacote** não são emitidos pelo bot (vão para o painel, como na emissão automática). Antes de pedir CONFIRMAR o bot confere a configuração fiscal (emissão ativa, chave do provedor, certificado em dia). Sem cliente citado a busca olha os últimos 30 dias; citando o cliente, até 12 meses. O cancelamento pede o motivo (15 a 255 caracteres, regra do provedor) antes da confirmação. Recusas dos use cases viram texto fixo: o bot não repassa mensagem de erro do provedor.
- `Appointment.source` registra a origem: `APP`, `PUBLIC` ou `WHATSAPP_OWNER_BOT` (usado no selo "via WhatsApp" do painel).
- Auditoria: toda ação executada vira linha em `owner_bot_action_logs` (ação, status, request redigido, telefone mascarado).

## Atendente de IA no WhatsApp (cliente final)

- O atendente de IA conversa com o **cliente final** do salão (o assistente da seção anterior é do **dono**). Ele é **por salão** e responde automaticamente no WhatsApp.
- **Qual salão atender é resolvido pelo número do cliente**: `client_identities.normalizedPhone` → `client_salon_links` com `status = CONFIRMED` (portal do cliente) **ou** `salon_clients.normalizedWhatsapp` (CRM do salão). Cliente de mais de uma unidade → o bot pergunta e o cliente responde com o número da unidade (15 min no Redis). Cliente sem nenhum vínculo → a mensagem é **ignorada** (sem resposta e sem spam).
- A resposta sai pela **mesma instância** em que o cliente escreveu: instância `shop-<barbershopId>` (número do próprio salão) ou a instância compartilhada da IA (`EVOLUTION_AI_INSTANCE_NAME`). A instância da plataforma (`EVOLUTION_INSTANCE_NAME`) é do assistente do dono e **não** é atendida pela IA — assim os dois nunca respondem à mesma mensagem.
- Webhook de entrada: `POST /api/webhooks/evolution/ai`, autenticado por `EVOLUTION_WEBHOOK_SECRET` (mesmo segredo do assistente do dono), processado na fila BullMQ `whatsapp-ai`. Se a fila falhar, devolve 503 para permitir reentrega pelo provedor.
- **Kill switch por salão**: `Barbershop.whatsappAiEnabled` (começa `false`). `PUT /api/barbershops/:id/ai/settings` liga e desliga. Salão inativo, sem assinatura/trial válido ou com a IA desligada → mensagem ignorada.
- Respostas usam **dados reais do salão**: endereço/cidade do `Barbershop`, quadro de horários do `Schedule`, serviços e preços do `Service` (`publicBookable` e `active`). Nada de endereço ou horário fixo no código.
- Detecção de intenção por **palavra-chave determinística** (sem LLM): `scheduling`, `reschedule`, `cancel`, `pricing`, `hours`, `location`, `human_transfer`, `invoice`, `pix`, `promotions`, `queue`, `loyalty`, `products`, `greeting`, `farewell`, `unknown`. Palavra curta casa por token exato ("boa noite" não vira saudação por causa do "oi" dentro de "noite").
- Intenção `unknown` (confiança < 0.5) ou pedido explícito de atendente → a conversa vai para `TRANSFERRED_TO_HUMAN` e o log fica como `HYBRID`. Agendamento também fica `HYBRID` (a IA coleta os dados, um atendente confirma). **Cancelar (`cancel`) e remarcar (`reschedule`) sempre transferem para um atendente** (`HUMAN_HANDOFF_INTENTS`): a IA só lista os próximos horários do cliente e avisa que um atendente confirma — nunca cancela nem remarca sozinha.
- **Consultas respondidas pela IA** (`whatsappAiInfo.ts`, dados reais, sempre filtrados por `barbershopId`; dados do cliente só pelo telefone da conversa): `invoice` (notas `AUTHORIZED` com `pdfUrl` de agendamentos do telefone), `pix` (chave `depositPixKey` + sinais `PENDING` não vencidos do telefone), `promotions` (vouchers ativos e públicos + combos vigentes), `queue` (posição na fila `WAITING`, ordem `joinedAt`/`id`; salão só-agenda responde que não há fila), `loyalty` (visitas, recompensas e cashback do programa ativo), `products` (vitrine `RETAIL`/`BOTH` com estoque − reservas abertas; "quanto custa a pomada?" cai aqui quando o texto não cita um serviço). Falha na consulta vira resposta segura ("responda atendente"), nunca derruba a conversa.
- Idempotência: `key.id` da Evolution vira chave no Redis (`whatsappai:msg:{id}`, 24h); teto de **10 respostas por minuto** por número (`whatsappai:rate:{phone}`).
- Telefone é gravado no formato canônico **55 + número** (`normalizeWhatsAppPhone`); a busca considera as variantes com e sem DDI, porque o cadastro pode ter vindo em formatos diferentes.
- Conversas, mensagens e logs de intenção ficam em `ai_conversations` / `ai_messages` / `ai_intent_logs` (visíveis no painel do dono). O OWNER só acessa o **próprio** salão (o id da URL é conferido com o usuário).
- A lista de unidades é ordenada por nome (ordem estável entre a pergunta e a escolha pelo número).
- **Deploy**: runbook em `docs/WHATSAPP_AI_DEPLOY.md`; `npm run whatsappai:check` confere as envs (instância própria, segredo do webhook, Redis/DB) e imprime a URL de webhook a configurar na Evolution. No boot, o processo avisa quando `EVOLUTION_AI_INSTANCE_NAME`/`EVOLUTION_WEBHOOK_SECRET` faltam.

## Controle master do WhatsApp

- `PlatformWhatsAppSetting` é um singleton (`id = "global"`). `aiGloballyEnabled` e `ownerBotGloballyEnabled` são kill switches globais; `outboundPaused` pausa **todo** envio de WhatsApp da plataforma.
- O gate de `outboundPaused` fica em `sendWhatsAppMessageDetailed`/`sendWhatsAppMessage`/`sendWhatsAppMedia` (`shared/services/evolutionApiService.ts`), então vale para fila, campanhas, lembretes, indicações, reenvios e **OTP de login do cliente**. Não duplicar o gate nos workers.
- Falha ao ler a configuração global → **modo seguro**: IA/assistente desligados e `outboundPaused = true` (não envia). Cache curto (5 s) é invalidado em toda escrita. No modo seguro **o OTP de login também fica bloqueado** (o gate de pausa vale para todo envio, inclusive o de autenticação).
- Webhooks de entrada (`/webhooks/evolution/ai` e `/webhooks/evolution/platform`) checam o segredo antes do parser e respondem `{ success: true, data: { ignored: motivo } }` quando o kill switch do bot está desligado ou o evento é ignorado — sem enfileirar.
- Reenvio de entrega só ocorre fora de `outboundPaused`, com motivo ≥10 caracteres, e bloqueia entrega em estado terminal. Supressão é consultada por `destinationHash` + canal; preferência é consultada por **salão + tipo** e **não** é consultada quando `NotificationDelivery.barbershopId` é nulo (evita bloquear por preferência de outro salão).
- Ações de mutação do painel master exigem `WHATSAPP_MANAGE`; leitura exige `WHATSAPP_READ`. O `/auth/me` devolve `internalPermissions` para `MASTER_ADMIN` (lista vazia = acesso total, mesma regra do backend) e o front esconde ações sem permissão.
- Lote de salões aceita 1–50 ids únicos; cada salão alterado gera uma linha de auditoria própria.
- Reconectar/deslogar instância exige apenas `reason` (schema estrito) e é auditado; reconexão pode devolver `qrcodeBase64` para leitura no painel.
- Filas expõem telefone **mascarado** (`phoneMasked`), nunca o número completo.
- **Lista de instâncias** (`GET /admin/whatsapp/instances`) pagina as instâncias de salão (`page`, `limit` padrão 20, máximo 50) e devolve `meta { total, page, limit, totalPages }`. As instâncias da IA e da plataforma aparecem sempre na **primeira página** e ficam **fora** da contagem de salões. O estado de cada instância da página é resolvido com concorrência máxima de **5** e timeout de **3 s por chamada**: erro, timeout ou Evolution não configurada → `unreachable` com `error` curto (sem stack e sem segredo); `close` só quando a Evolution respondeu que a instância está fechada. O overview usa a mesma resolução (`allSettled`), sem derrubar a tela.
- **Filas do painel master**: o gateway reusa as filas já instanciadas (`whatsappQueue`, `whatsappAiQueue`, `ownerBotQueue`) — nenhuma conexão nova por request. O parâmetro `:queue` é validado por enum Zod na rota. `reprocess` só aceita job no estado `failed` (outro estado → 409 com o estado atual); `clean` só aceita `failed` ou `completed` (job `active`, `waiting` ou `delayed` → 409). Leitura indisponível **não** é engolida: a fila vem como `{ available: false, error }` e o front mostra "fila indisponível" em vez de zeros.
- **Falhas de envio**: `GET /admin/whatsapp/notifications/failed` devolve `retryable: boolean` e, quando `false`, `notRetryableReason` ("Envios pausados globalmente", "Destinatário suprimido", "Reclamação do destinatário", "Envios rejeitados pelo destinatário", "Preferência de WhatsApp desligada"), calculado com a mesma regra do reenvio — a UI nunca oferece o que a API recusa.

## Reprocessamento de CRM (backfill)

- `CrmBackfillRun` registra cada execução com `scope` (`TENANT` = um salão via `POST /crm/backfill`; `GLOBAL` = lote do master via `POST /crm/backfill/all`) e `triggeredById`. Índice `(scope, startedAt)` para o histórico.
- Um segundo backfill do mesmo salão enquanto o anterior está `RUNNING` responde **409** ("Já existe um reprocessamento em andamento para este salão"); o lote global também recusa quando já há run `GLOBAL` em andamento.
- Histórico do master: `GET /admin/crm/backfill/runs` (`DASHBOARD_READ`) pagina (`page`/`limit`, máx. 50) com filtros `status`/`scope`/`barbershopId`, devolve o nome do salão, `triggeredBy { id, name, email }` e `meta.running`/`meta.runningGlobal`. `runningGlobal` conta runs `GLOBAL` em `RUNNING` **independente dos filtros** — é a trava usada pelo front para bloquear um novo disparo global mesmo com a página/filtro atual sem esse registro.

## Importação de planilhas via WhatsApp (bot do dono)

- O assistente baixa a mídia via Evolution, valida tipo/tamanho pelo conteúdo (`validateImportFile`) e cria o lote com `source=WHATSAPP_OWNER_BOT`; revisão/mapeamento/confirmação/desfazer continuam no painel (deep link).
- Mídia sem texto no atendente de IA é ignorada (sem custo de IA nem resposta).
- Bot do dono: áudio/vídeo/tipos não suportados respondem "Só consigo importar planilhas por aqui. Envie um arquivo .xlsx, .xls, .ods, .xlsm, PDF com texto ou .csv/.tsv/.txt." (sem mencionar foto) sem tentar baixar; imagem sem OCR disponível recebe orientação para enviar planilha.
- Vínculo com mais de um salão: não baixa nem processa; guarda mídia pendente em Redis (TTL 10 min) e pergunta a unidade; **qualquer resposta que não seja número válido** conta como inválida — a lista repete uma vez e a segunda cancela; expirado avisa para reenviar. Um único vínculo mantém o fluxo atual.
- **Pausado = silêncio total**: `outboundPaused`/kill switch cortam QUALQUER resposta do assistente (inclusive recusas de importação, que acontecem antes do ponto de envio). A checagem mora no `reply` do serviço, não só no transporte.
- Garantias antes de baixar, nesta ordem fixa: vínculo ativo → OWNER → assinatura/trial → segmento com alvos de importação → cota de upload (`checkImportQuota`) → kill switch/`outboundPaused` (pausado = **silêncio**: não responde e não importa) → instância da plataforma → tipo de mídia → tamanho do arquivo. Nenhuma recusa chega no download. Idempotência por `messageId` (chave Redis com TTL 24 h); arquivo temporário removido em erro.
- O `remoteJid` do webhook atravessa a fila até o download (`downloadEvolutionMedia`) — não é derivado do telefone.
- SSRF: `downloadEvolutionMedia` aceita apenas host/porta/esquema de `EVOLUTION_API_URL`, bloqueia endereços de metadados (`169.254.169.254`, `metadata.google.internal`) mesmo em host permitido, não segue redirect, timeout de 30 s, `Content-Length` conferido antes de ler o corpo e reader **cancelado** ao estourar o limite de bytes; base64 checado antes de decodificar.
- Auditoria: `DATA_IMPORT_UPLOAD` (use case, única vez, com `source` nos detalhes), `DATA_IMPORT_CONFIRM/CANCEL/UNDO` (controller); log de ações do bot (`owner-bot/action-logs`) registra **recebida** (`IMPORT_MEDIA_RECEIVED`/SUCCESS), **recusada** (`IMPORT_MEDIA_REJECTED`/BLOCKED, com motivo) e **criada** (`IMPORT_MEDIA_CREATED`/SUCCESS). Número não vinculado **não** grava log — `barbershopId` é obrigatório com foreign key e não se inventa id.
- Rastreio de registros criados via `ImportCreatedEntity` (join table), não coluna nas tabelas de negócio.

## Importação de planilhas — origem e auditoria

- Cada `ImportBatch` tem `source` (`WEB` por padrão, `WHATSAPP_OWNER_BOT` quando o dono envia o arquivo pelo assistente no WhatsApp). O assistente baixa a mídia via Evolution, valida tipo/tamanho pelo conteúdo (`validateImportFile`) e cria o lote; a revisão/mapeamento/confirmação/desfazer continuam no painel.
- Ações auditadas: `DATA_IMPORT_UPLOAD`, `DATA_IMPORT_CONFIRM`, `DATA_IMPORT_CANCEL`, `DATA_IMPORT_UNDO` (AuditLog, com `barbershopId`).
- A importação por imagem (OCR) existe **no painel** (wizard de importação), com feature flag `OCR_IMPORT_ENABLED`; o bot do dono no WhatsApp **não** aceita imagem — ele orienta o envio da planilha.

## Importação por imagem (OCR)

- Feature flag `OCR_IMPORT_ENABLED` (padrão **off**). Com a flag off, o upload de imagem é recusado **antes de qualquer acesso ao banco**, com o código `OCR_DISABLED` e a mensagem "A importação por imagem está desativada…".
- O OCR é **local** (Tesseract.js) e sem rede: o `traineddata` tem de estar em `OCR_TESSDATA_PATH` (`<caminho>/por.traineddata` e `<caminho>/eng.traineddata`). Sem os arquivos, o upload é recusado com `OCR_TRAINEDDATA_MISSING` (503) — nunca há tentativa de download.
- A imagem vira uma tabela com cabeçalhos **genéricos** ("Coluna 1", "Coluna 2"…): o **destino** (clientes, serviços, agenda…) e o **mapeamento** coluna → campo são escolhidos pelo dono, no mesmo fluxo da planilha. O destino gravado no lote antes da escolha é só o valor inicial (`CLIENTS`), igual ao das planilhas.
- Piso de resolução: a régua é a largura da **região da tabela** (`REPORT.md` linha 80: 693 px para telefone, 924 px para valor), medida na escala da imagem **original** (o redimensionamento para OCR não pode baixar a régua). Abaixo de 693 px a imagem é recusada (`OCR_IMAGE_LOW_RESOLUTION`); entre 693 e 924 px a validação avisa que os valores podem estar errados.
- Confiança por célula: guardada num arquivo lateral ao lado do CSV do lote (sem coluna nova no banco, sem migration). O gate `gateOcrLinha` vira `revisar` da linha no dry-run, usando o mapeamento escolhido pelo dono.
- O botão confirmar fica travado enquanto houver célula pendente: o dono **corrige** o valor ou **aceita** explicitamente cada célula (`PATCH /imports/:batchId/review`), e a validação roda de novo. O backend recusa a confirmação com `OCR_REVIEW_PENDING` (409) se sobrar pendência.
- Erros com código próprio (nunca "erro interno"): `OCR_DISABLED`, `OCR_QUEUE_FULL` (429), `OCR_IMAGE_TOO_LARGE` (413), `OCR_IMAGE_FORMAT_INVALID` (400), `OCR_IMAGE_LOW_RESOLUTION` (400), `OCR_TRAINEDDATA_MISSING` (503), `OCR_NO_TABLE` (400), `OCR_REVIEW_PENDING` (409).
- `CASE_FEES` por imagem: `caseNumber` (CNJ) e `percent` são obrigatórios — sem as duas colunas na foto o mapa é recusado. O CNJ lido de foto é frágil: a célula vai para revisão quando a confiança é baixa e quando o número não parece CNJ.

## Importação de processos (`CASES`)

- Alvo disponível apenas para o segmento `LAW_FIRM` (feature `caseManagement`); oculto para os demais segmentos via `availableImportTargets`.
- Identidade do cliente: telefone (WhatsApp) é a chave; cliente com o mesmo telefone não é duplicado — criado se não existir.
- Dedupe de processo: número do processo repetido já existente no salão → `SKIPPED`; sem número, dedupe por cliente + apelido do caso (case-insensitive).
- CNJ: dígito verificador inválido gera **apenas aviso** na prévia, não bloqueia a importação (processos antigos podem não seguir o padrão).
- Advogado responsável: resolvido pelo nome na equipe; ausente ou ambíguo entra sem responsável, com aviso, nunca rejeita a linha.
- Sigilo: `shareWithClient` nasce `false`; número de processo, apelido, área, parte adversária, tribunal e observações não saem para o cliente nem em mensagens.
- Sem lançamento financeiro: processo importado não cria caixa, receita, honorário, comissão nem `CashMovement`. `PAID` importado não lança caixa.
- Campos de valor (`claimedAmount`, `awardedAmount`) são dados do processo, não do faturamento; honorário de êxito vem dos atendimentos concluídos vinculados ao caso (`Appointment.caseId`).

## Importação de planilhas (assistente do dono)

- Só o **dono** importa (`authorize(["MASTER_ADMIN","OWNER"])` + `setRlsContext`): importar dado é decisão do responsável pelo salão.
- Fluxo em 7 passos com **dry-run** obrigatório: `validate` é somente leitura — nada é gravado antes da confirmação do dono.
- **Identidade**: telefone identifica o cliente (mesma regra do CRM); serviço é identificado pelo nome no salão; agendamento pela chave **salão + serviço + dia + hora + cliente**; produto por SKU → código de barras → nome. Reimportar o mesmo arquivo **não duplica** — a linha equivalente vira `SKIPPED`.
- **Multi-aba (fase 2)**: uma planilha pode ter várias abas, cada uma com o seu tipo (10 alvos); o lote misto grava `targetType: "MIXED"` e processa as abas na ordem de dependência entre os tipos, nunca na ordem das abas.
- **Importar histórico alimenta o CRM, não o caixa**: sem mensagem (WhatsApp/e-mail), sem convite de avaliação, sem comissão e sem lançamento financeiro. A opção "contar valores no histórico financeiro" só entra em jogo quando o dono liga. Estoque inicial vira movimento `IMPORT`; "valor já pago" do fiado é pagamento sem caixa.
- **Contadores de CRM** (`crmCounters.ts`): ao concluir o lote, o cliente importado ganha `totalAppointments` e `lastVisitAt` (visita = `COMPLETED`/`CHECKED_IN`). Nada mais muda. Idempotente via `ImportBatch.crmCountersAppliedAt` — reprocessar a fila não conta duas vezes. Aplicado **antes** de fechar o lote, para o `updatedAt` do cliente não travar o desfazer.
- `sendReviewInvitations` é aceita e guardada, e **nada é disparado**.
- Cliente importado nasce com `marketingOptIn: false` — histórico importado nunca vira campanha.
- **Desfazer** (30 dias) remove só o que o lote criou **e** o que ninguém tocou depois, cobrindo os 12 tipos de entidade: o que o lote criou é removido; o que ele **substituiu** é **restaurado** do snapshot `{before, applied}`; o que foi editado depois (detectado pelo `applied` ou pelo status, já que horário/folga não têm `updatedAt`) é preservado, com o motivo no relatório (`removed`/`kept`/`restored`).
- Limites: 10 MB por arquivo, 20.000 linhas, 10 abas, 1 importação ativa por salão, 5 importações por hora (`IMPORT_MAX_BATCHES_PER_HOUR`), arquivo temporário guardado por 7 dias e apagado no fim do processamento.
- **Fase 1 — o formato vem do CONTEÚDO (magic bytes), nunca da extensão nem do mimetype**: `detectImportFormat` decide pelo arquivo, e `validateImportFile` só usa o nome enviado para exibição. São lidos `.xlsx`, `.xlsm` (macro nunca é executada), `.xls` (OLE2), `.ods` (OpenDocument), PDF com texto e texto delimitado (`.csv`/`.tsv`/`.txt`, separador detectado pelo conteúdo). Um `.csv` que é XLSX é lido como XLSX; um `.xlsx` que é CSV é lido como CSV. Formato não suportado, ZIP que não é planilha, PDF sem texto, binário disfarçado de texto e ZIP bomb são recusados com mensagem clara. Cada formato novo tem arquivo de exemplo **e** caso hostil em `src/modules/dataImport/utils/fixtures/` (gerados por `scripts/generate-import-fixtures.mjs`).
- **Mimetype da mídia do WhatsApp é só filtro de entrada**: `downloadEvolutionMedia` aceita os mimetypes de `.xlsx`, `.xlsm`, `.xls`, `.ods`, PDF, texto delimitado e imagem (áudio/vídeo/executável são recusados antes do download) — mas o formato do lote é decidido depois pelo **conteúdo** (`detectImportFormat`). Um `.xls` que chega com nome `.ods` continua sendo lido como `.xls`.
- **Tamanho declarado nunca é acreditado**: `.xls` (container OLE2) e PDF (objetos com `/Length`) **declaram** o tamanho do conteúdo. `inspectOle2` e `inspectPdf` comparam a declaração com o arquivo real e recusam o que mente — antes de qualquer leitura e antes de gravar em disco. PDF com mais de 10 páginas (`MAX_IMPORT_PDF_PAGES`) é recusado antes da extração do texto.
- **A planilha é dado, nunca programa**: fórmula não é avaliada (entra só o valor literal guardado) e link externo não é resolvido (nenhuma requisição de rede; entra o rótulo do link, nunca o endereço).
- **Planilha do mundo real**: multi-aba (cada aba com seu cabeçalho), células mescladas (o valor não duplica a linha), cabeçalho fora da 1ª linha (capa vira aviso), linha de total e rodapé descartados (contados no aviso) e data em serial do Excel convertida na normalização.
- **Número da planilha vira texto sem perder dígito**: telefone sem zero à esquerda (11 dígitos) é preservado; zero à esquerda (prefixo de operadora/antigo DDD) é removido; DDI 55 é removido; **notação científica é rejeitada** (`1,23456789E+10` tem 11 dígitos e pareceria um telefone válido, mas os dígitos são outros) — nunca vira identidade de cliente. CPF/documento deve estar como **texto** na planilha.
- Detalhes completos em `docs/IMPORTACAO_PLANILHAS.md`.

## Exportação de processos e honorários (F4)

- **Segmento**: as abas `Processos` e `Honorários de êxito` só aparecem na exportação para segmento `LAW_FIRM` (feature `caseManagement`), via `hasSegmentFeature`.
- **Sigilo (`cases`)**: a aba `Processos` só entra na planilha quando o segmento é `LAW_FIRM` **e** a opção `includeCase` está ligada. Sem `includeCase`, nenhum dado de caso/processo sai da exportação (mesma regra do relatório de honorários).
- **Sigilo (`caseFees`)**: a aba `Honorários de êxito` entra para escritórios jurídicos mesmo sem `includeCase`, mas as colunas que identificam o processo (número e apelido) saem vazias quando `includeCase` está desligado. As observações internas do honorário também saem vazias sem `includeCase`.
- **Período**:
  - **Processos**: não filtra por período. Exporta todos os processos do escritório (backup completo), independentemente da data de abertura.
  - **Honorários de êxito**: filtra por vencimento (`dueDate`) dentro do período escolhido, com fallback para `createdAt` quando o honorário não tem vencimento. Quando o período é "Tudo", exporta todos os honorários.
  - Honorários nunca entram no caixa nem no financeiro: não há coluna de pagamento, lançamento ou recebimento.
- **Anonimização na aba Processos (`cases`)**: a aba `Processos` **pode** ser exportada com `anonymize` ligado — a anonimização não é bloqueio, é mascaramento. Com `anonymize=true` **e** `includeCase=true`, saem mascarados **todos** os campos pessoais da aba:
  - nome e WhatsApp do cliente;
  - número do processo;
  - apelido do caso (`nickname`);
  - parte adversária (`opponent`);
  - título do processo (`title`);
  - advogado responsável (`responsibleStaff.name`).

  Permanecem legíveis: valores (`claimedAmount`, `awardedAmount`), datas, situação, prioridade, área de atuação e órgão julgador. A exigência de `includeCase=true` para a aba `Processos` continua valendo com `anonymize` ligado — o que muda é apenas o conteúdo das células, não o gate.
- **Anonimização na aba Honorários de êxito (`caseFees`)**: a aba também **pode** ser exportada com `anonymize` ligado. Com `anonymize=true` **e** `includeCase=true`:
  - número do processo sai **mascarado** (não vazio, não cru);
  - apelido do caso (`nickname`) sai **mascarado**;
  - **Observações saem vazias** — a nota interna do escritório não é mascarável campo a campo, então é omitida por inteiro.

  Sem `includeCase` (e com ou sem `anonymize`), número, apelido e Observações já saíam vazios. Valores (`percent`, `baseAmount`, `amount`), situação, vencimento, parcelas e data de criação permanecem legíveis.
- **Campos de valor** (`claimedAmount`, `awardedAmount`, `percent`, `baseAmount`, `amount`) são dados do processo, não do faturamento.

## Imagens de referência do agendamento

Detalhe completo em [`docs/REFERENCE_IMAGES.md`](../REFERENCE_IMAGES.md).

- **Sempre opcional**: agendamento sem imagens é um agendamento normal. Falha no upload **nunca** impede o agendamento — a imagem é descartada e o agendamento segue sem ela.
- **Política por segmento (fonte única)**: `REFERENCE_IMAGES_SEGMENT_POLICY` (`src/shared/segments/referenceImagesPolicy.ts`) decide para os **23** segmentos do enum `BusinessSegment`. **14 ON** (barbearia, salão de cabelo, nails, cílios/sobrancelhas, beleza, estética, spa, maquiagem, petshop, veterinária, lava jato, fotografia, tatuagem/piercing, assistência técnica) e **9 OFF** (`AUTO_REPAIR`, `COACHING`, `PRIVATE_CLASSES`, `HOME_SERVICES`, `PHYSIOTHERAPY`, `NUTRITION`, `PSYCHOTHERAPY`, `LAW_FIRM`, `OTHER`).
- **OFF = invisível**: a UI não renderiza o bloco (sem espaço reservado) e a API recusa o upload com **403 `REFERENCE_IMAGES_NOT_AVAILABLE`**.
- **Chave do dono** (`Barbershop.referenceImagesEnabled`): `null` herda o padrão do segmento; `true`/`false` é decisão explícita. A chave do dono **não** consegue ligar um segmento sensível — a API recusa o `PATCH /settings` com o mesmo 403.
- **Rótulo por segmento** (nunca genérico): o texto do bloco vem de `policy.label` ("Referências de unha", "Foto do seu pet", "Fotos da tatuagem e do piercing"…). O front **não duplica** a tabela: consome `GET /barbershops/:barbershopId/reference-images/config`.
- **Limites**: ≤ **5** imagens por agendamento, **5 MB** por imagem, JPEG/PNG/WebP, legenda opcional ≤ **140** caracteres, ≤ **6000 px** por lado. **HEIC é recusado** com mensagem clara (não há conversão no pipeline) e a API expõe `heicSupported: false`.
- **Validação pelo conteúdo**: magic bytes + tipo real + decode (`sharp`) + dimensões. O `Content-Type` e o nome do arquivo são ignorados; o `public_id` é gerado pelo servidor.
- **EXIF/GPS removidos no servidor**: re-encode com `sharp(...).rotate().strip()` antes de gravar. O nome do arquivo do cliente é descartado.
- **Privacidade**: Cloudinary `type: authenticated` (asset **privado**, nunca em perfil público/Posts). O banco guarda **só o `publicId`**; a leitura usa **URL assinada de 300 s** gerada sob demanda.
- **Retenção (LGPD)**: cancelamento → remoção imediata; órfã (enviada, nunca anexada) → expira em **24 h**; concluída → removida **90 dias** depois (`REFERENCE_IMAGES_RETENTION_DAYS`). O cron `referenceImagesCleanup` (`17 * * * *`) é idempotente, com lock distribuído e auditoria (`CronRun`).
- **Ordem de remoção**: storage primeiro, banco depois — se o storage falhar, a linha permanece para o cron reprocessar (nada fica órfão invisível).
- **Sessão de upload**: o backend gera `uploadSessionId` + `uploadToken` (só o `sha256` vai para o banco). A posse é provada por **sessão OU telefone**.
- **Vínculo**: `referenceImageIds` (≤5) + `referenceImageUploadSessionId` no payload do agendamento; o vínculo acontece **na mesma transação** da criação (`createAppointmentAtomic`). Só `PENDING` do **mesmo salão** com sessão/telefone válido é aceito — o resto é ignorado sem quebrar o agendamento.
- **Motor de preço intocado**: referências não entram em combo/promoção/snapshot de preço.
- **IDOR/RLS**: a tabela `appointment_reference_images` usa a política `tenant_isolation` canônica com `FORCE ROW LEVEL SECURITY`; listagem e remoção conferem o tenant do agendamento.
- **DI com classe exige `@inject(Classe)`**: o runtime é `tsx`/esbuild (sem metadata de decorator). Dependência de classe sem `@inject` explícito entra como `undefined` e a rota só quebra em runtime — o teste de integração "DI: o container resolve os use cases…" trava isso.

## Notificações

- Evolution WhatsApp: opcional; sem credenciais = no-op / falha isolada.
- E-mail Resend + filas BullMQ; allowlist em dev.
- Aviso de cancelamento ao cliente: dispara uma única vez no `CancelAppointmentUseCase`, depois da persistência, em fire-and-forget; falha de envio não desfaz o cancelamento. O serviço central respeita a preferência `APPOINTMENT_CANCELED`, o opt-out do destinatário, o acesso de plano/assinatura e a pausa global do WhatsApp, inclusive no modo legado `NOTIFICATION_V2_MODE=disabled`.
- Aviso de cancelamento **ao dono** (cliente cancela pelo link público): dispara no `PublicAppointmentManagementUseCase.cancel`, depois da persistência, em fire-and-forget — a resposta ao cliente não espera o envio. Vale para **todo** cancelamento do cliente (não só os urgentes); a mensagem destaca a urgência quando o horário é < 24h. O e-mail urgente já existente (`appointment_urgent_cancelled`, janela de 24h) **permanece como está** e não é duplicado. Destino: números vinculados ao robô do dono (`findActiveOwnerPhonesByShop`), enviados **pela instância da plataforma**; sem número vinculado, só log. Guardas reaproveitadas do aviso ao cliente: tenant demo, status encerrado, horário já passado (fuso do salão), acesso de plano/assinatura (`hasOwnerBotAccess`), preferência do salão, kill switch/pausa global e opt-out do destinatário.
- **Preferências por audiência** (`notificationRegistry.ts`): o aviso ao **cliente** usa o tipo `APPOINTMENT_CANCELED` (audiência `CLIENT`) e o aviso ao **dono** usa o tipo próprio `APPOINTMENT_CANCELED_OWNER` (audiência `SHOP`). São duas chaves independentes: desligar "aviso ao cliente" **não** desliga "aviso ao dono" (e vice-versa). `NotificationPreference.type` é `VarChar(80)` (não é enum do banco), então adicionar um tipo **não exige migration** — o tipo novo aparece sozinho no painel de preferências (`listNotificationPreferences()`) e nas salões sem linha gravada vale o default (ligado).
- Crons: lembretes de agenda, publisher de posts, etc.

## Pagamentos

Providers **implementados:** Asaas, AbacatePay, Mercado Pago.

- **Produção (default):** só Asaas (`paymentProviders.ts` fallback `["ASAAS"]`).
- Override: env `PAYMENT_PROVIDERS_ENABLED`.
- Webhooks com verificação de assinatura/token; modo inseguro só com flag explícita de não-produção.
