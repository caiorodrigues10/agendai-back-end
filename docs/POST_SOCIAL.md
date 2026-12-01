# Posts e perfil social do salão

## Feature flag do módulo de Posts (`POSTS_ENABLED`)

O módulo de Posts (Design v3) é **feature flag**, **desligado por padrão**.

| Item | Valor |
|---|---|
| Variável | `POSTS_ENABLED` |
| Default | **desligado** (variável ausente = desligado) |
| Semântica | **só** o valor `"true"` liga (ignora espaços e caixa). `"false"`, `"0"`, `"1"` e a ausência mantêm **desligado**; **valor inválido faz o boot falhar** com mensagem explícita (`POSTS_ENABLED` aceita apenas `true`/`false`/`0`/`1`) |
| Fonte da verdade | `src/config/env.ts` → `isPostsEnabled()` (lê `process.env` a cada chamada) e `parsePostsEnabled()` |

**Nada é removido**: rotas, tabelas, contratos OpenAPI, arte do Design v3 e
testes continuam no repositório. A flag só decide o que responde e o que roda.

### Efeito com `POSTS_ENABLED=false`

| Camada | Comportamento |
|---|---|
| Cron de auto-post (`postPublisher.cron.ts`) | **não é agendado**; uma única linha de log info: `Módulo de Posts desligado — cron de publicação de posts não agendado`. Nenhum post é gerado automaticamente |
| `/api/posts*` (criar, editar, publicar, prévia, catálogo, mídia, WhatsApp, listagem) | **404** com o formato padrão `{ success: false, message, code: "POSTS_DISABLED", correlationId }`. O guard roda no `onRequest`: **não toca** banco, renderizador, Cloudinary nem pool de worker |
| Pool de render (`postRenderPool.ts`) | `renderPostSpec()` recusa com `AppError` 404/`POSTS_DISABLED` **antes** de criar qualquer thread — com a flag off nenhum worker nasce |
| Leitura pública (`GET /api/feed`, `/api/salons/:id/stories`, `/gallery`, `/tagged`) | **200 com lista vazia** (`{ success: true, data: [] }`) — não expõe post antigo e não quebra cliente antigo que espera 200 |
| Leitura pública por id (`GET /api/salons/:id/posts/:postId`) e comentários | **404** (`POSTS_DISABLED`) |
| Escritas sociais (comentários, marcações, moderação) | **404** (`POSTS_DISABLED`) |
| Contrato OpenAPI | **inalterado** — as rotas continuam registradas e o guard é um hook de runtime; o golden não oscila com a flag |

### Como reativar

```bash
# backend (.env / variável de ambiente do deploy)
POSTS_ENABLED=true
```

O frontend tem a flag equivalente `VITE_POSTS_ENABLED` (ver
`frontend/docs/POSTS-PERFIL-SOCIAL.md`). **Ligue as duas na mesma janela de
deploy**: front ligado + back desligado mostra a tela e recebe 404 do servidor;
front desligado + back ligado não faz nenhuma requisição. Nenhuma das duas
combinações quebra a API.

### Testes

- A suíte existente roda com `POSTS_ENABLED=true` (harness em
  `src/tests/setup.ts`) para preservar o comportamento atual.
- `src/shared/infra/http/routes/postsFeatureFlag.routes.spec.ts` cobre a flag
  desligada (404 em `/api/posts*`, listas públicas vazias, nenhuma chamada de
  render) e ligada (comportamento atual).
- `src/shared/infra/cron/postPublisher.cron.spec.ts` e
  `src/shared/infra/worker/postRenderPool.spec.ts` cobrem o cron não
  agendado e o render recusado sem worker.

## Conteúdo e mídia

O motor vigente é o **Design v3**: o catálogo por segmento vem de
`GET /api/posts/designs`, a prévia de `POST /api/posts/designs/preview` e a
arte final é materializada em `POST /api/posts` / `PATCH /api/posts/:id`.
O gerador legado (catálogo `postTemplates.ts`, paletas, preview SVG e
`POST /posts/generate`) foi removido; essas rotas respondem **404**.

O conjunto curado de apoio vive em
`src/modules/posts/templates/assets/stocks/gen/` (69 JPEG, chaves
`<segmento>-a|-b|-c`, allowlist única em `_engine/stocks.ts`). São artes
**ilustrativas**, não resultados de clientes. O conjunto legado
`stocks/_legacy/` foi preservado apenas como baseline do gate antimosaico e
não é usado em runtime.

Fotos enviadas precisam pertencer à biblioteca do salão. Posts antigos não podem
ser publicados/agendados sem as fotos exigidas pelo modelo legado
(`LEGACY_REQUIRED_MEDIA`: `antes-depois` = 2; `transformacao`,
`profissional-destaque` e `editorial-minimalista` = 1; qualquer outra chave =
0). Rascunhos incompletos são permitidos. Vídeos usam o upload existente do
salão, limite de 25 MB e identificação de tenant no arquivo. Publicação e
envio por WhatsApp permanecem ações diferentes.

## Auto-post de abertura

O cron publica, no horário de abertura real do salão, um post com:

- **headline**: `Hoje abrimos às HH:MM.` (horário cadastrado no dia);
- **serviços**: os serviços **ativos** do cadastro, com nome e preço reais,
  no máximo 8 (mesmo teto do `designContent`) e na ordem do cadastro;
- **nada mais**: sem CTA, sem promoção, sem combo, sem validade e sem preço
  padrão.

Salão fechado ou sem horário no dia **não gera post**. Serviço sem preço
(0/null) aparece **sem preço** — nunca "R$ 0" nem "sob consulta". Sem serviços
ativos, o post sai só com a headline: **sem bloco de serviços e sem espaço
reservado** na arte. Em `LAW_FIRM` (e qualquer segmento com
`advertisingRestricted`), só os **nomes** dos serviços entram — preço, promoção,
validade e CTA são removidos antes de persistir e de renderizar.

## Título e CTA públicos

`title` e `ctaText` são as colunas legadas preenchidas pelo dono. Quando estão
vazias — posts antigos gravados sem título/CTA e posts novos salvos pelo editor
Design v3, que grava o texto em `designContent` — a leitura pública usa
`designContent.headline` e `designContent.cta` como fallback. O fallback é
**somente-leitura**: nada é gravado de volta no banco. Vale tanto no feed
público (`GET /feed`) quanto no perfil social
(`GET /api/salons/:salonId/posts/:postId`).

## Perfil público

- Post permanente: `/saloes/:salonId/posts/:postId` no frontend.
- Perfil do salão: `/queue/:salonId?tab=profile`.
- Stories: publicações no formato `STORY`, disponíveis por 24 horas desde `publishedAt` (com fallback para `createdAt` apenas em dados legados).
- Rascunhos, posts agendados e salões inativos não entram nas leituras públicas.
- Vídeos preservam o arquivo original; a imagem gerada pode ser usada como capa.
- Avaliações reutilizam o módulo de reputação. Não criar nota, seguidores, depoimentos ou contadores fictícios. Respeitar `showAverage` e o limiar de avaliações do backend.

## API social (prefixo `/api`)

| Método | Rota | Autorização |
|---|---|---|
| GET | `/salons/:salonId/posts/:postId` | Pública, post publicado do salão |
| GET | `/salons/:salonId/stories` | Pública, stories ativos |
| GET | `/salons/:salonId/posts/:postId/comments?page=1` | Pública, 20 comentários por página |
| POST | `/salons/:salonId/posts/:postId/comments` | Staff JWT válido ou sessão OTP de cliente |
| DELETE | `/salons/:salonId/posts/:postId/comments/:commentId` | Autor, proprietário do salão ou MASTER_ADMIN |
| GET | `/salons/:salonId/tagged?pending=false` | Pública, apenas marcações aprovadas |
| GET | `/salons/:salonId/tagged?pending=true` | Proprietário do salão ou MASTER_ADMIN |
| POST | `/salons/:salonId/posts/:postId/tags` | Equipe do salão autor ou MASTER_ADMIN |
| PATCH | `/salons/:salonId/tags/:tagId` | Proprietário do salão marcado ou MASTER_ADMIN |

Comentários: texto simples, entre 1 e 500 caracteres após trim; sem HTML. Identificação pública limitada ao nome. Criação limitada a 10 requisições/minuto. Staff é revalidado como ativo no banco; cliente precisa de identidade com telefone verificado. Avaliar um atendimento continua exigindo o token do módulo de reputação — comentar um post não concede essa permissão.

Marcações: `{ targetBarbershopId }` solicita; `{ approve: true|false }` aprova/rejeita. Um salão não se marca a si mesmo, nem marca stories. Um post só pode ter uma solicitação por salão. Rejeitar remove a marcação. Deletar o post remove comentários e marcações por FK/cascade.

## Banco e implantação

Migration: `20261002000004_add_post_social_interactions`. Cria `post_comments` e `post_tags`, índices de paginação/FK, constraints, RLS e revogação de acesso direto de `anon`/`authenticated` no Supabase. Não usar `db push`.

Aplicar pelo fluxo normal de deploy, com `prisma migrate deploy`, **antes** de iniciar o backend novo. `start:prod` já executa essa etapa. Esta entrega não executa migrations no banco de produção.

Validação isolada da SQL, incluindo grants, RLS, FKs e cascade:

```powershell
node scripts/verify-post-social-migration.mjs <caminho-do-modulo-PGlite>
npm run test:unit -- src/modules/feed/social src/modules/posts
npm run typecheck
npm run build
npm run docs:check
```

O script PGlite cria um banco em memória e não lê `DATABASE_URL`. Os testes HTTP usam injeção Fastify e dependências isoladas; não são testes contra serviços de produção.
