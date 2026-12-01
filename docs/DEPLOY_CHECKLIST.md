# Checklist de deploy — compartilhamento `/s/salon/:id` + grade 4:5

> **Status: RASCUNHO histórico para revisão — nenhum passo de deploy deste checklist foi executado.**
> **Nota de estado (2026-11-27):** o rollout `price-split` e o gate por
> allowlist do Design v3 foram encerrados no backend. O modelo especial não
> faz mais parte do catálogo e o Design v3 está sempre disponível; as linhas
> históricas de PR abaixo não descrevem o contrato vigente.
> **Nota de estado (2026-11-29):** a leva atual traz o sistema de **Combos e
> Promoções** (motor de preço no servidor, painel do dono, cupom/combo na
> agenda) e a **RLS das tabelas de ofertas**, com **4 migrations pendentes**
> (`20261122195537_add_post_design_v3`, `20261122220000_add_post_design_content`,
> `20261129120000_add_combos_promotions_pricing`, `20261129130000_offers_rls`).
> Ordem, SQL de conferência antes/depois, smoke tests, flags e rollback por tag:
> **§12**. O módulo de Posts continua **desligado** (`POSTS_ENABLED` /
> `VITE_POSTS_ENABLED`), ver §11.
> **Nota de estado (2026-11-28):** o gerador legado de posts foi removido do
> backend. As 5 rotas legadas (`GET /posts/templates`,
> `GET /posts/templates/:key/preview`, `GET /posts/palettes`,
> `GET /posts/preview`, `POST /posts/generate`) respondem **404** e os campos
> legados `templateKey`, `paletteKey`, `designOptions` e `priceSplit` são
> recusados com **400** em create/update. **Nenhuma migration** acompanha esta
> entrega: as colunas legadas permanecem no schema Prisma e as rotas de
> agendamento (`schedule`, `cancel-schedule`, `GET /posts/scheduled`)
> permanecem ativas. Ver §10.
> Escopo original: back `#6` (`feat/post-format-portrait-default`) e `#7` (`feat/share-salon-meta`);
> front `#2` (`feat/post-grid-4x5-og-cap`) e `#3` (`feat/share-url-salon-route`);
> ativação do rewrite `/s/*` no host do front; e PR1 de tráfego do backend (§9).
> Documentos relacionados: [RELEASE_PLAN.md](RELEASE_PLAN.md) (processo de merge/segredos),
> [RUNBOOK_MIGRATIONS.md](RUNBOOK_MIGRATIONS.md) (Prisma), [CLOUDINARY_SETUP.md](CLOUDINARY_SETUP.md),
> front `docs/agents/BUSINESS_RULES.md` → "Ativação em staging" e `docs/agents/DELIVERY_CHECKS.md` (smoke).
> Ordem dos itens é obrigatória. Nada de push direto em `main`, nada de `--force`.

---

## 0. Gates antes de qualquer passo

- [ ] Todos os PRs deste escopo com CI verde e `MERGEABLE` (hoje: front `#2`/`#3` verdes;
      back `#6`/`#7` com `Secret scan` falhando por findings históricos de `.env` — ver §0.1).
- [ ] Revisão do próprio checklist e aprovação do dono do deploy.
- [ ] Janela de deploy combinada (back e front) e pessoa de plantão para rollback.
- [ ] Rollback previsto: build anterior do front e release anterior do back localizáveis
      (número do deploy/commit) **antes** de começar.

### 0.1 Pendência conhecida: `Secret scan` do back

O job `secrets` (gitleaks, histórico completo) falha com 7 findings de `.env` em commits
de 07/2026 e **bloqueia o job `backend`** (`needs: secrets`). Falha igual em `main` e em
todos os PRs abertos — não é regressão deste escopo. Correção prevista no próprio
`.gitleaks.toml`: rotacionar as credenciais no provedor e depois aplicar
`docs/security/gitleaksignore.draft` por fingerprint. **Não contornar** com allowlist.

- [ ] Decisão registrada: (a) rotacionar + aplicar o draft antes do merge, ou
      (b) seguir com CI local equivalente (`docs:check`, `typecheck`, `test:unit`,
      `test:security`, `prisma validate`) assumindo o gate manual.

---

## 1. Variáveis de ambiente do backend (painel da plataforma, não no `.env` do repo)

| # | Env | Valor | Obrigatória | Efeito se ausente | Como validar |
|---|---|---|---|---|---|
| 1 | `NODE_ENV` | `production` | Sim | Helmet sai do modo produção: **CSP e HSTS desligados** (`app.ts` liga só com `isProd`), logs no modo dev | Log de boot com `"env":"production"` |
| 2 | `PUBLIC_APP_URL` | `https://<origem do app>` **sem barra final** (igual à `VITE_PUBLIC_SITE_URL` do front) | Sim | Em produção cai para a origem da requisição (errada atrás de proxy) em canonical/`og:url`/redirect; aviso no boot | Sem a linha `PUBLIC_APP_URL ausente em produção` no boot + `curl -sI .../s/salon/<id>` conferindo `<link rel="canonical" href="https://<app>/..."` |
| 3 | `PUBLIC_API_URL` | `https://<origem da API>` sem barra (pode ser igual à 2 se `/api` estiver exposto nela) | Sim, salvo quando `/api` vive na origem da 2 | Sem capa, `og:image` sai de `PUBLIC_APP_URL`; sem nenhuma das duas, o `og:image` é **omitido**; aviso no boot | Sem a linha `PUBLIC_API_URL ausente em produção` + `curl -s .../s/salon/<id> \| grep og:image` → URL absoluta que responde `200` |
| 4 | `TRUST_PROXY` | `1` (número de hops) ou CIDRs do proxy — **nunca `true`** | Sim, atrás de proxy | `request.protocol`/`hostname` ignoram `X-Forwarded-Proto/Host` → origem vira `http://` interna; rate limit/brute force/audit log passam a compartilhar a cota de todos; aviso no boot | Sem as linhas `TRUST_PROXY ausente/true em produção` + teste com `curl -H "X-Forwarded-Proto: https" -H "X-Forwarded-Host: <app>"` refletido no HTML (só funciona com o hop correto) |
| 5 | `CLOUDINARY_CLOUD_NAME`<br>`CLOUDINARY_API_KEY`<br>`CLOUDINARY_API_SECRET` | credencial do cloud (ver [CLOUDINARY_SETUP.md](CLOUDINARY_SETUP.md)) | Sim | Upload de imagem falha com `503` na primeira tentativa (`CloudinaryStorageProvider`); sem capa nova não há prévia com foto | Upload de teste no painel ou chamada assinada; ver também §6 |
 | 6 | `ALLOWED_ORIGINS` | incluir a origem exata do front (mesma da 2) | Sim | Chamadas de `https://<app>` para `/api` devolvem `403` de CORS (a rota deixa de responder para o front) | `curl -sI -H "Origin: https://<app>" "https://<API>/api/barbershops/<id>/page-theme/og-image"` → `access-control-allow-origin` |
| 7 | `RUN_MIGRATIONS` | `true` em **uma** instância `PROCESS_ROLE=api`; `false` nas demais | Sim | Duplicidade de migration ou migration não aplicada | [RUNBOOK_MIGRATIONS.md](RUNBOOK_MIGRATIONS.md) + `prisma migrate status` |
| 8 | `LOG_LEVEL` | `info` (ou conforme padrão) | Não | — | — |

Checklist de envs:

- [ ] 1–5 configuradas no painel **e conferidas uma a uma** (coluna "Como validar").
- [ ] Boot da API sem nenhum aviso de `TRUST_PROXY`/`PUBLIC_APP_URL`/`PUBLIC_API_URL`.
- [ ] `npx prisma validate` e `npx prisma migrate status` ok no ambiente alvo
      (hoje existe `20261023210000_bootstrap_master_admin` em `main` pendente em ambiente local).
- [ ] Nenhum segredo novo escrito em PR/issue/comentário.

---

## 2. Ordem de merge dos PRs

| # | Repo | PR | Branch | Por que nesta posição |
|---|---|---|---|---|
| 1 | back | [#6](https://github.com/caiorodrigues10/agendai-back-end/pull/6) `feat(posts): formato padrão price-split 4:5` | `feat/post-format-portrait-default` | Publica `defaultFormat` em `GET /api/posts/templates`, que o front `#2` lê. Sem ele o front usa o fallback local (funciona, mas a regra fica duplicada nos dois lados). |
| 2 | back | [#7](https://github.com/caiorodrigues10/agendai-back-end/pull/7) `feat(share): rota GET /s/salon/:id` | `feat/share-salon-meta` | Cria a rota servida pelo rewrite. Merge **antes** de qualquer ativação de `/s/*`. Não toca `prisma/`. |
| 3 | front | [#2](https://github.com/caiorodrigues10/agendai/pull/2) `feat(posts): grade 4:5 + catálogo + og:image JPEG` | `feat/post-grid-4x5-og-cap` | Independente do back em runtime (usa o fallback do `#6` se este ainda não estiver deployado). Pode ser mergeado junto com 1–2. |
| 4 | — | **Deploy do back** (§3) | — | Só depois dos merges 1–2: a rota precisa existir em produção antes do link do front circular. |
| 5 | front | [#3](https://github.com/caiorodrigues10/agendai/pull/3) `feat(share): link público do perfil vira /s/salon/:id` | `feat/share-url-salon-route` | Passa o botão **Compartilhar** a gerar `/s/salon/:id`. Depois do deploy do back para não gerar link 404 no meio do caminho. |
| 6 | front | [#1](https://github.com/caiorodrigues10/agendai/pull/1) `chore: baseline de warnings 491` | `chore/lint-warning-ratchet` | Independente; merge quando quiser (o `#2` já assume a baseline 491). |

Regras:

- [ ] Merge **somente via PR**, com CI verde; `main` nunca recebe push direto.
- [ ] Se `main` avançar e os PRs ficarem `BEHIND`, novo merge de `origin/main` na branch e revalidar checks antes do merge.
- [ ] PRs `#5` e `#3` do back (price-split/allowlist) e outros do front **não fazem parte deste escopo** — não misturar no mesmo deploy se não estiverem prontos.
- [ ] Deploy do front **sem** o rewrite ligado (§4) antes do §5.

---

## 3. Deploy do backend (após §2 itens 1–2)

- [ ] `RUN_MIGRATIONS=true` só numa instância; demais com `false` (§1.7).
- [ ] CI do back verde ou gate manual documentado (§0.1); em CI: `docs:check`, `prisma validate`,
      `migrate deploy` + `migrate status` + checagem de drift, `typecheck`, `test:security`, `vitest run`.
- [ ] Pós-deploy, no host público (`<API>`):

  ```bash
  ID=<uuid de um salão ativo>
  curl -sI https://<API>/s/salon/$ID            # 200, text/html, etag, cache-control: max-age=300
  curl -s  https://<API>/s/salon/$ID | head -30  # canonical/og:url = PUBLIC_APP_URL, og:image absoluto
  curl -s  https://<API>/s/salon/$ID | grep -c '<script'   # 0
  curl -sI https://<API>/s/salon/$ID -H "If-None-Match: <etag>"   # 304
  curl -sI https://<API>/s/salon/11111111-1111-1111-1111-111111111111  # 404 + HTML noindex
  curl -sI "https://<API>/api/barbershops/$ID/page-theme/og-image"      # 200 image/*
  curl -sI -H "Origin: https://<app>" "https://<API>/api/barbershops/$ID/page-theme/og-image" | grep -i "access-control-allow-origin"  # presente (CORS /api)
  curl -sI -H "Origin: https://<app>" "https://<API>/s/salon/$ID"     | grep -i "access-control-allow-origin"  # VAZIO (rota fora do CORS)
  curl -sI -H "Origin: https://origem-nao-permitida.com" "https://<API>/api/barbershops/$ID/page-theme/og-image"  # 403 (allowlist)
  ```

- [ ] Log de boot sem avisos de env (§1).
- [ ] Smoke do front sobre o back novo: login, dashboard, upload de imagem (§6 do
      front `DELIVERY_CHECKS.md` — as 6 etapas).

---

## 4. Deploy do front **sem** o rewrite (após §2 item 5)

- [ ] Merge do `#2` e `#3`, build e deploy do site estático (Render: `npm install && npm run build` → `dist`).
- [ ] `VITE_PUBLIC_SITE_URL` do build = mesma origem do `PUBLIC_APP_URL` do back.
- [ ] Smoke público: `npm run build && npm run test:e2e` (e o smoke manual de
      `DELIVERY_CHECKS.md`).
- [ ] Conferir que `/s/salon/<id>` **ainda** devolve o `index.html` da SPA (rewrite desligado) —
      é o estado esperado nesta etapa e a prova de que o §5 ainda não rodou.

---

## 5. Ativação do rewrite `/s/*` + testes de staging e de crawler

> A regra está **comentada** em `render.yaml` (Render) e `public/_redirects` (Netlify/Cloudflare)
> por decisão desta entrega. Ativar apenas com a URL pública do back confirmada.

### 5.1 Staging/preview (antes de produção)

- [ ] Descomentar a regra **no ambiente de staging/preview** com a URL real do back
      (`source: /s/*` → `destination: https://<API>/s/*`; em `_redirects`: `/s/*  https://<API>/s/*  200`).
      A regra precisa ficar **antes** do catch-all da SPA.
- [ ] Deploy do front nesse ambiente.
- [ ] Testes (todos apontando para o **host do front**):
  1. [ ] `curl -s https://<front>/s/salon/<id> | head -30` → tem `<title>`, `og:url` e
         `<meta http-equiv="refresh"`; se vier `<div id="root">` a regra está inativa ou depois do catch-all.
  2. [ ] `curl -sI https://<front>/s/salon/<id>` → `content-type: text/html` + cabeçalhos do back
         (`etag`, `cache-control: public, max-age=300`); id inexistente → `404` HTML (não `200` da SPA).
  3. [ ] `curl -s https://<front>/s/salon/<id> | grep -o 'property="og:image" content="[^"]*"'` e
         `curl -sI <valor>` → `200` (valida também a origem de `/api`/`PUBLIC_API_URL`).
  4. [ ] Crawler/preview: Facebook Sharing Debugger (ou opengraph.xyz/LinkedIn Post Inspector)
         na URL do staging → título, descrição e imagem aparecem; sem erro de "sem imagem".
  5. [ ] Compartilhamento real: WhatsApp/LinkedIn → prévia renderizada e clique abre o perfil
         (`/queue/<id>?tab=profile`).
- [ ] Registrar prints/URLs das préviaes como evidência.

### 5.2 Produção (só com 5.1 verde)

- [ ] Mesma regra comentada → descomentada com a URL de produção, deploy do front.
- [ ] Repetir os 5 testes de 5.1 contra o domínio de produção.
- [ ] Conferir cabeçalhos de cache/CDN: o `etag`/`max-age=300` do back não pode ser
      substituído por cache longo do CDN sem revalidação (prévia antiga duraria 5 min, ok;
      duraria horas, não).
- [ ] Smoke completo do front (login, dashboard, configurações, upload) — §6 de `DELIVERY_CHECKS.md`.

---

## 6. Pós-ativação

- [ ] Botão **Compartilhar** do painel gera `${VITE_PUBLIC_SITE_URL}/s/salon/<id>` e a prévia sai correta.
- [ ] Log de boot sem avisos de env; nenhum erro novo 5xx nas primeiras horas (correlation ID).
- [ ] Revisar que nenhum outro `source`/rota do host do front foi afetado pela regra nova.
- [ ] Registrar no plano de release: versão do back, commit do front, horário, resultado.

---

## 7. Rollback (por camada — executar de cima para baixo, na primeira falha)

| # | Camada | Ação | Efeito | Dado afetado? |
|---|---|---|---|---|
| 1 | Rewrite (mais rápido) | Recomentar/remover a regra `source: /s/*` e redeploy do front (ou reverter no painel do host) | `/s/salon/:id` volta a cair no `index.html` da SPA; links quebram só enquanto a regra estiver fora — na prática volta ao comportamento pré-entrega (sem prévia) | Não |
| 2 | Build do front | Reverter o commit de rewrite se ele já estiver versionado (`git revert`) + redeploy, ou redeploy da build anterior | Idem 1 | Não |
| 3 | Link do front | `git revert a87fae9` (`feat/share-url-salon-route`) + redeploy | Botão volta a gerar `/queue/<id>?tab=profile`; previews antigos já publicados continuam válidos no crawler | Não |
| 4 | Grade (front) | `git revert a80e30b` + redeploy | Grade volta ao `aspect-square` (recorte de arte volta ao comportamento antigo) | Não |
| 5 | Release do back | Redeploy da release anterior (`#7`/`#6` não aplicados) | Rota `/s/salon/:id` e `defaultFormat` somem; `/s/*` com regra ainda ligada devolve **404** → fazer o passo 1 **antes** desse se a prévia for crítica | Não (nenhuma migration nova neste escopo) |
| 6 | Envs | Corrigir no painel e reiniciar (sem novo build) | `PUBLIC_API_URL`/`PUBLIC_APP_URL` erradas afetam só os metadados; `TRUST_PROXY` errado afeta rate limit/brute force e a origem pública | Não |
| 7 | Credenciais | Rotacionar Cloudinary/`.env` se uma chave vazou (§0.1) | Exige novo valor no painel | Não |

Regras de rollback:

- [ ] Ordem padrão: **1 → 2 → 3 → 4 → 5 → 6** (o mais reversível e sem build primeiro).
- [ ] **Nunca** desligar `TRUST_PROXY` atrás de proxy como "rollback" — colapsa o rate limit
      (todos os IPs viram um só) e invalida os avisos de boot; se precisar, corrigir o valor
      (hops/CIDR), não remover.
- [ ] **Não** rodar `prisma migrate down` (o projeto não usa down migrations; ver
      [RUNBOOK_MIGRATIONS.md](RUNBOOK_MIGRATIONS.md)). Neste escopo não há migration nova —
      rollback de schema é aplicável apenas se um PR futuro adicionar uma; nesse caso, nova
      migration de correção, nunca editar a aplicada.
- [ ] Após cada rollback, repetir o smoke mínimo de §4/§5 e registrar horário + motivo.

---

## 8. Evidências a anexar

- [ ] Prints/URLs das préviaes (staging e produção) e resultado dos 5 testes de §5.
- [ ] Versão do back (commit), commit do front e horário dos dois deploys.
- [ ] Log de boot limpo (sem avisos de env) e ausência de 5xx correlacionados.
- [ ] Smoke manual completo (6 etapas de `DELIVERY_CHECKS.md`).

---

## 9. PR1 — tráfego anônimo do site (backend)

> Esta seção é independente do rewrite `/s/*` acima. O backend pode ser
> implantado com o ingestion desligado; o beacon do frontend só deve ser
> publicado após a validação desta seção. `TRAFFIC_BEACON_ENABLED=false` é o
> padrão seguro e deve permanecer assim até a etapa 9.4.

### 9.1 Gates antes do deploy

- [ ] PR1 com CI verde, incluindo `typecheck`, suíte unitária, integração,
      `prisma validate`, `migrate status`, diff de drift e contrato OpenAPI.
- [ ] Migration `20261115120000_site_traffic_tracking` revisada: é aditiva,
      cria `site_traffic_daily` (incluindo a linha agregada `all`),
      `site_traffic_hourly`, `site_traffic_origin_daily` e
      `user_activity_daily`, e revoga `ALL` de `PUBLIC`/papéis anônimos. O
      backfill de seis meses roda no job pós-boot, não dentro da migration.
- [ ] `internal:traffic:read` aplicada aos perfis internos existentes; perfil
      legado sem lista explícita e `internal:all` continuam com acesso default.
- [ ] Redis acessível pelo processo API e pelo processo `scheduler`.
- [ ] O processo `scheduler` registra o cron horário; processos API/worker não
      registram crons. Réplicas do scheduler usam Redis e PostgreSQL
      compartilhados, e `withCronLock` + `CronRun` impedem execução duplicada.
- [ ] Backup do banco e plano de rollback aprovados (rollback operacional em
      §9.5; **não** usar `prisma migrate down`).

### 9.2 Variáveis obrigatórias

| Env | Valor inicial | Efeito/validação |
|---|---|---|
| `TRAFFIC_BEACON_ENABLED` | `false` | Kill switch. Com `false`, `POST /api/ping` responde **204 sem contar**; somente o literal `true` habilita a coleta. |
| `TRAFFIC_IGNORE_HOSTS` | vazio | Hosts extras nunca contados, separados por vírgula (ex.: staging/demo). |
| `TRAFFIC_RATE_LIMIT_MAX` | `120` | Cota por IP resolvido/minuto, compartilhada entre réplicas via salt Redis diário; excesso é descartado silenciosamente, sem 429. |
| `TRUST_PROXY` | hops ou CIDRs reais do proxy | Obrigatório atrás de proxy. **Nunca `true`**. Define qual `X-Forwarded-For` é confiável e separa visitors/rate limit. |
| `REDIS_URL` | segredo do ambiente | Usado no request path e na consolidação; testar conectividade antes de ativar. |
| `PROCESS_ROLE` | `api` / `scheduler` | API recebe requests; scheduler recebe o cron de consolidação. `RUN_MIGRATIONS=false` no serviço normal. |

### 9.3 Aplicação e validação

- [ ] Implantar primeiro a API com `TRAFFIC_BEACON_ENABLED=false` e
      `RUN_MIGRATIONS=false`.
- [ ] Aplicar a migration por uma única instância/job:
      `npx prisma migrate deploy` com `DATABASE_URL` e `DIRECT_URL` no mesmo
      alvo **e, de preferência, no mesmo papel PostgreSQL do runtime**. Se o
      papel de migration for diferente, executar os `GRANT` abaixo como
      owner/administrador **depois** da migration.
- [ ] Se API e scheduler compartilham `<api_role>`, conceder exatamente:

  ```sql
  GRANT USAGE ON SCHEMA public TO <api_role>;

  GRANT SELECT, INSERT, UPDATE ON TABLE
    public.site_traffic_daily,
    public.site_traffic_hourly,
    public.site_traffic_origin_daily,
    public.user_activity_daily
  TO <api_role>;

  GRANT SELECT, INSERT, UPDATE ON TABLE public.cron_runs TO <api_role>;
  ```

- [ ] Se API e scheduler usam papéis diferentes, conceder a divisão mínima:

  ```sql
  GRANT USAGE ON SCHEMA public TO <api_role>, <scheduler_role>;

  GRANT SELECT ON TABLE
    public.site_traffic_daily,
    public.site_traffic_hourly,
    public.site_traffic_origin_daily,
    public.user_activity_daily
  TO <api_role>;

  GRANT INSERT, UPDATE ON TABLE public.user_activity_daily TO <api_role>;

  GRANT SELECT, INSERT, UPDATE ON TABLE
    public.site_traffic_daily,
    public.site_traffic_hourly,
    public.site_traffic_origin_daily
  TO <scheduler_role>;

  GRANT SELECT, INSERT, UPDATE ON TABLE public.cron_runs TO <scheduler_role>;
  ```

  `cron_runs` é necessário para a segunda barreira de `withCronLock`; um papel de
  scheduler já usado pelos demais crons normalmente já possui esse privilégio.

  Não conceder `DELETE`, `TRUNCATE`, `REFERENCES`, sequences ou `BYPASSRLS`:
  o runtime não usa nenhum deles e as tabelas não possuem sequence.

- [ ] Validar os privilégios efetivos antes do boot:

  ```sql
  SELECT role_name,
         has_schema_privilege(role_name, 'public', 'USAGE') AS can_use_public
  FROM (VALUES
    ('<api_role>'),
    ('<scheduler_role>')
  ) AS roles(role_name);

  SELECT role_name,
         table_name,
         privilege,
         has_table_privilege(
           role_name,
           format('%I.%I', 'public', table_name),
           privilege
         ) AS granted
  FROM (VALUES
    ('<api_role>', 'site_traffic_daily', 'SELECT'),
    ('<api_role>', 'site_traffic_hourly', 'SELECT'),
    ('<api_role>', 'site_traffic_origin_daily', 'SELECT'),
    ('<api_role>', 'user_activity_daily', 'SELECT'),
    ('<api_role>', 'user_activity_daily', 'INSERT'),
    ('<api_role>', 'user_activity_daily', 'UPDATE'),
    ('<scheduler_role>', 'site_traffic_daily', 'SELECT'),
    ('<scheduler_role>', 'site_traffic_daily', 'INSERT'),
    ('<scheduler_role>', 'site_traffic_daily', 'UPDATE'),
    ('<scheduler_role>', 'site_traffic_hourly', 'SELECT'),
    ('<scheduler_role>', 'site_traffic_hourly', 'INSERT'),
    ('<scheduler_role>', 'site_traffic_hourly', 'UPDATE'),
    ('<scheduler_role>', 'site_traffic_origin_daily', 'SELECT'),
    ('<scheduler_role>', 'site_traffic_origin_daily', 'INSERT'),
    ('<scheduler_role>', 'site_traffic_origin_daily', 'UPDATE'),
    ('<scheduler_role>', 'cron_runs', 'SELECT'),
    ('<scheduler_role>', 'cron_runs', 'INSERT'),
    ('<scheduler_role>', 'cron_runs', 'UPDATE')
  ) AS required(role_name, table_name, privilege);
  ```

  Se API e scheduler compartilham o mesmo papel, use `<api_role>` nos dois
  blocos. Resultado esperado: `can_use_public=true` e `granted=true` em todas
  as linhas. Sem `USAGE`: `42501 permission denied for schema public`. Sem
  `SELECT`: relatório/export 500. Sem `INSERT`/`UPDATE`: atividade ou
  consolidação falham com `42501 permission denied for table ...`; no caso de
  `user_activity_daily`, os logins e refresh continuam 200 e somente o dia/usuário
  da métrica pode ficar ausente. Sem privilégio em `cron_runs`, o tick não
  executa porque `withCronLock` não consegue ler/criar/registrar a barreira
  idempotente.
- [ ] Depois dos `GRANT`, executar `npx prisma migrate status` e o
      `prisma migrate diff --from-url … --to-schema-datamodel --exit-code`
      do [RUNBOOK_MIGRATIONS.md](RUNBOOK_MIGRATIONS.md); drift deve sair vazio.
- [ ] Executar uma única vez o backfill pós-boot antes de usar a métrica de
      usuários distintos:

  ```bash
  npm run traffic:backfill:user-activity
  ```

  O job usa seis lotes mensais, cada um em transação própria, e é idempotente.
  O launcher usa o TypeScript no checkout e o bundle `dist/` na imagem de
  produção. Se falhar, corrigir a causa e repetir o comando; ele não regrava
  dias já existentes.
- [ ] Confirmar no log de boot que o cron de tráfego foi agendado no processo
      `scheduler` e que o Redis está acessível. O tick horário deve consolidar
      o dia anterior e o dia corrente parcial; o relatório `period=day` precisa
      mostrar o dia corrente.
- [ ] Confirmar a prova automatizada de `TRUST_PROXY` em
      `src/tests/integration/siteTrafficBeacon.integration.spec.ts`: com
      `TRUST_PROXY=1`, dois `X-Forwarded-For` distintos no mesmo proxy geram
      **dois** visitors; o endereço do proxy não vira a identidade. A mesma
      suíte prova que a cota por IP é compartilhada entre instâncias e que o
      limite de 200 hosts de origem é atômico sob concorrência.
- [ ] Em staging isolado, fazer o smoke abaixo com User-Agent de navegador
      (bots/headless são descartados), `Origin` presente e igual à origem
      permitida. As duas respostas devem ser `204`:

  ```bash
  curl -i -X POST "https://<API>/api/ping" \
    -H "Content-Type: text/plain" \
    -H "Origin: https://<app>" \
    -H "User-Agent: Mozilla/5.0 (smoke de staging)" \
    -H "X-Forwarded-For: 203.0.113.10" \
    --data 'p=/'

  curl -i -X POST "https://<API>/api/ping" \
    -H "Content-Type: text/plain" \
    -H "Origin: https://<app>" \
    -H "User-Agent: Mozilla/5.0 (smoke de staging)" \
    -H "X-Forwarded-For: 203.0.113.11" \
    --data 'p=/'

  DAY=$(TZ=America/Sao_Paulo date +%F)
  redis-cli PFCOUNT "traffic:h:${DAY}:public_site"   # esperado >= 2 em staging isolado
  redis-cli PFCOUNT "traffic:h:${DAY}:all"            # agregado global; esperado >= 2
  ```

- [ ] Verificar o relatório `GET /api/admin/traffic?period=day&area=all` com um
      `MASTER_ADMIN` que tenha `internal:traffic:read`; um usuário sem a
      permissão deve receber `403`. O dia corrente deve aparecer na série e os
      totais `all` devem usar a linha agregada (não a soma das áreas locais).
      O export CSV usa a mesma autorização.
- [ ] Confirmar no relatório `loss.counterRegressions` e
      `loss.redisUnavailableDrops`; qualquer valor diferente de zero exige
      investigação antes de ampliar o tráfego. O contador de regressões é
      escopado à linha `all`/área consultada, para não contar a mesma perda
      duas vezes.
- [ ] **Nesta entrega e no deploy correspondente, manter
      `TRAFFIC_BEACON_ENABLED=false` e `RUN_MIGRATIONS=false`; não ativar o
      beacon.** Uma ativação futura exige nova aprovação explícita depois dos
      testes acima.

### 9.4 Ativação futura do beacon no frontend

- [ ] O PR do frontend envia `POST /api/ping` com `Content-Type: text/plain`,
      sem token, cookie, payload identificável, query string ou ID de rota.
- [ ] Confirmar que DNT/GPC, bots/headless, prefetch/prerender (inclusive
      `Purpose: prerender` isolado), origem não permitida e hosts ignorados
      continuam descartados; a resposta permanece `204`. O contrato OpenAPI
      declara `204` com `text/plain`.
- [ ] Monitorar erros 5xx, disponibilidade do Redis e o relatório de perda nas
      primeiras horas. Não ativar o frontend com a API em modo desligado sem
      registrar a decisão.

### 9.5 Rollback operacional

- [ ] Kill switch: definir `TRAFFIC_BEACON_ENABLED=false` e reiniciar/recarregar
      a API. A rota continua em `204`, mas não grava contadores.
- [ ] Manter as tabelas e a permissão `internal:traffic:read`; elas são
      aditivas e preservam a série para investigação. **Não** executar
      `prisma migrate down`, `db push` ou remover dados manualmente.
- [ ] Se a identidade estiver errada por proxy, corrigir `TRUST_PROXY` para os
      hops/CIDRs reais e reiniciar. **Não** desligar `TRUST_PROXY` atrás de
      proxy: isso faria todos os clientes compartilharem o IP do proxy.
- [ ] Se o frontend estiver gerando tráfego indevido, publicar primeiro a versão
      sem beacon; o backend pode permanecer ligado sem receber novas coletas.
- [ ] Registrar horário, motivo, commit/versão e evidência do relatório em cada
      rollback.

---

## 10. Design v3 + remoção do gerador legado de posts (2026-11-28)

> Seção nova, independente das seções históricas acima.
>
> **Escopo:** ativar o Design v3 (catálogo, prévia, arte final) e remover o
> gerador legado. As **duas migrations** desta entrega são **aditivas**
> (`ADD COLUMN`, nullable) — **não há `DROP`, não há backfill e não há
> migration de remoção**. As colunas legadas (`templateKey`, `paletteKey`,
> `designOptions`) continuam no schema.
>
> **Este checklist não executa nada em produção.** Cada item é para o
> operador rodar no ambiente alvo, com backup e janela aprovados.
>
> **Tags de rollback:** `pre-legacy-removal` e `pre-final-cleanup` (backend e
> frontend).

### 10.1 Gates antes do deploy

- [ ] Contrato OpenAPI revisado: `npm run contract:openapi:update` (o golden
      perde as 5 rotas legadas e o schema `designOptions` do body).
- [ ] `npm run typecheck`, `npm run typecheck:design`, `npm run test:unit`,
      `npm run test:integration`, `npm run build`, `npm run architecture:check`,
      `npm run docs:check` e `git diff --check` verdes.
- [ ] Frontend Design v3 **já implantado junto** com o backend (ver §10.4):
      a auditoria textual confirmou que o frontend não chama as 5 rotas
      legadas nem envia `templateKey`, `paletteKey`, `designOptions` ou
      `priceSplit`.
- [ ] Backup do banco alvo feito e **verificado** (restaurável) antes da
      §10.2.
- [ ] Sem segredo novo em painel/repo. As envs de IA de posts
      (`AI_PROVIDER_ORDER`, `GEMINI_API_KEY`, `GEMINI_MODEL`,
      `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`,
      `DEEPSEEK_API_KEY`) podem ser **removidas do painel** depois do deploy —
      a API não as lê mais. `OPENAI_API_KEY` continua válida para o spike de OCR.

### 10.2 Migrations do Design v3 (`prisma migrate deploy`)

As duas migrations são **aditivas** (coluna nullable, `ADD COLUMN`): o código
anterior ignora `designKey`/`designVersion`/`designOverrides`/`designContent`
e continua funcionando com elas aplicadas.

| Ordem | Migration | Efeito |
|---|---|---|
| 1 | `20261122195537_add_post_design_v3` | `feed_posts.designKey VARCHAR(64)`, `feed_posts.designOverrides JSONB`, `feed_posts.designVersion INTEGER` (todas nullable) |
| 2 | `20261122220000_add_post_design_content` | `feed_posts.designContent JSONB` (nullable) |

> O prefixo de toda migration nova deve ser **estritamente maior** que
> `20261122220000` (ver [RUNBOOK_MIGRATIONS.md](RUNBOOK_MIGRATIONS.md) e o
> `AGENTS.md`).

Procedimento (uma única instância; as demais com `RUN_MIGRATIONS=false`):

```bash
# 0. conferir o estado ANTES (não altera nada)
npx prisma migrate status

# 1. aplicar — aplicar em produção/staging é decisão do operador;
#    esta entrega NÃO executa migrations fora dos bancos locais.
npx prisma migrate deploy

# 2. conferir o estado DEPOIS
npx prisma migrate status        # esperado: "Database schema is up to date!"

# 3. drift: histórico × schema (deve sair vazio)
npx prisma migrate diff \
  --from-url "$DATABASE_URL" --to-schema-datamodel --exit-code
```

- [ ] `npx prisma migrate status` antes: as duas migrations aparecem como
      **pending** (ou já aplicadas, se o ambiente já as recebeu).
- [ ] `npx prisma migrate deploy` executado **em uma única instância**.
- [ ] `npx prisma migrate status` depois: "Database schema is up to date!",
      **0 pending**.
- [ ] `npx prisma migrate diff --from-url … --to-schema-datamodel` sai
      **vazio** (sem drift).
- [ ] **Nunca** `prisma migrate down` nem `prisma db push` — o projeto não usa
      down migrations e `db push` em produção pode apagar coluna.

Confirmação das colunas (somente leitura):

```sql
SELECT column_name, data_type, is_nullable
  FROM information_schema.columns
 WHERE table_name = 'feed_posts'
   AND column_name IN ('designKey','designVersion','designOverrides','designContent',
                       'templateKey','paletteKey','designOptions')
 ORDER BY column_name;
-- esperado: as 4 novas nullable + as 3 legadas ainda presentes
```

### 10.3 Logos: hosts em produção × allowlist (SQL somente leitura)

O motor Design v3 carrega a logo do salão **somente** por HTTPS e por host
da allowlist (`src/shared/services/secureImageLoader.ts`):

| Host | Regra |
|---|---|
| `res.cloudinary.com` | aceito (qualquer cloud name) |
| `storage.googleapis.com` | aceito **só** para o bucket de `GCS_BUCKET_NAME` |
| `GCS_PUBLIC_BASE_URL` | aceito **só** o origin/path exato configurado |
| qualquer outro | **recusado** → a arte degrada para o monograma (o post **não** quebra) e o log registra `host` + `reason`, nunca a URL completa |

SQL somente leitura para levantar o parque real de logos **antes** do deploy
(substitua `<GCS_BUCKET>` e `<GCS_PUBLIC_BASE_URL>` pelos valores do ambiente):

```sql
-- 1) hosts e contagem (leitura pura; não altera nada)
SELECT
  COALESCE(
    NULLIF(split_part(split_part(logoUrl, '://', 2), '/', 1), ''),
    '(vazio/nao-http)'
  ) AS host,
  COUNT(*) AS saloes
FROM barbershops
WHERE logoUrl IS NOT NULL AND btrim(logoUrl) <> ''
GROUP BY 1
ORDER BY 2 DESC;

-- 2) quebra por host: o que está DENTRA e o que está FORA da allowlist
SELECT
  CASE
    WHEN logoUrl LIKE 'https://res.cloudinary.com/%' THEN 'OK  res.cloudinary.com'
    WHEN logoUrl LIKE 'https://storage.googleapis.com/<GCS_BUCKET>/%' THEN 'OK  storage.googleapis.com (bucket do projeto)'
    WHEN logoUrl LIKE 'https://<GCS_PUBLIC_BASE_URL>%' THEN 'OK  GCS_PUBLIC_BASE_URL'
    WHEN logoUrl LIKE 'http://%' THEN 'FORA  http:// (o motor exige https)'
    ELSE 'FORA  host não permitido'
  END AS bucket,
  COUNT(*) AS saloes
FROM barbershops
WHERE logoUrl IS NOT NULL AND btrim(logoUrl) <> ''
GROUP BY 1
ORDER BY saloes DESC;

-- 3) confirmar qual storage está em uso (contagem por prefixo de pasta)
SELECT
  CASE
    WHEN logoUrl LIKE '%/image/upload/%' OR logoUrl LIKE '%/posts-art/%' THEN 'Cloudinary'
    WHEN logoUrl LIKE '%/barbershop%' OR logoUrl LIKE '%/barbershops/%' THEN 'GCS (pasta do tenant)'
    ELSE 'outro/indefinido'
  END AS storage_em_uso,
  COUNT(*) AS saloes
FROM barbershops
WHERE logoUrl IS NOT NULL AND btrim(logoUrl) <> ''
GROUP BY 1
ORDER BY 2 DESC;
```

> As três queries são **somente contagem**: nenhuma delas devolve a URL
> completa, só host/classe e contagem — a saída pode ir direto para o
> relatório de deploy sem vazar dado de tenant.

- [ ] Query 1 executada: inventário de hosts registrado.
- [ ] Query 2 executada: contagem `FORA` **zero** (ou, se > 0, plano de
      correção das URLs antes do deploy — a arte degrada para monograma, mas
      a logo some).
- [ ] Query 3 executada: storage em uso identificado (Cloudinary × GCS).
- [ ] Se `GCS_PUBLIC_BASE_URL` estiver configurado no painel, confirmar que
      o valor bate **exatamente** com o usado nas URLs (origin + path, sem
      barra final).

### 10.4 Deploy coordenado (backend + frontend juntos)

> O backend novo **rejeita** `templateKey`/`paletteKey`/`designOptions`/
> `priceSplit` com 400 e remove as 5 rotas legadas. O frontend novo só usa o
> Design v3. **Front antigo + back novo = editor quebrado**; **front novo +
> back antigo = campos legados ainda aceitos** (sem erro, mas o preview SVG e
> o catálogo legado continuam respondendo). Por isso os dois sobem na **mesma
> janela**.

- [ ] Janela combinada aprovada, com pessoa de plantão e **release anterior
      localizável** (backend: `69a055a`^ = `cb27a3b`; frontend: `f24c090`^ =
      `2b9f7b7`).
- [ ] **Ordem sugerida**:
  1. aplicar as migrations (§10.2) — **antes** de subir qualquer processo;
  2. subir o **backend** novo (`69a055a` ou superior);
  3. validar o smoke da API (§10.5);
  4. subir o **frontend** novo (`f24c090` ou superior);
  5. validar o smoke do front (§10.5).
- [ ] `RUN_MIGRATIONS=true` em **uma** instância; `false` nas demais.
- [ ] Nenhuma instância nova usa a tag `pre-final-cleanup` (é o estado
      **antes** da remoção — seria o rollback, não o deploy).

### 10.5 Smoke tests

#### API (§10.5.1)

  ```bash
  # 404: rotas legadas removidas
  for r in "/api/posts/templates" "/api/posts/palettes" "/api/posts/preview"; do
    curl -s -o /dev/null -w "%{http_code} $r\n" -H "Authorization: Bearer $TOKEN" "https://<API>$r"
  done
  curl -s -o /dev/null -w "%{http_code} /api/posts/templates/agenda-aberta/preview\n" \
    -H "Authorization: Bearer $TOKEN" "https://<API>/api/posts/templates/agenda-aberta/preview"
  curl -s -o /dev/null -w "%{http_code} POST /api/posts/generate\n" -X POST \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{}' "https://<API>/api/posts/generate"

  # 400: campo legado recusado (não persistido)
  for f in templateKey paletteKey designOptions priceSplit; do
    curl -s -X POST "https://<API>/api/posts" \
      -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
      -d "{\"barbershopId\":\"$SHOP\",\"type\":\"announcement\",\"$f\":\"agenda-aberta\"}" \
      | head -c 200   # success:false + mensagem citando "$f"
  done

  # 200/201: caminho Design v3 continua funcionando
  curl -s -o /dev/null -w "%{http_code} GET /api/posts/designs\n" \
    -H "Authorization: Bearer $TOKEN" "https://<API>/api/posts/designs?barbershopId=$SHOP"
  curl -s -o /dev/null -w "%{http_code} POST /api/posts/designs/preview\n" -X POST \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"barbershopId\":\"$SHOP\",\"designKey\":\"barbershop-ouro-escuro\",\"format\":\"portrait\"}" \
    "https://<API>/api/posts/designs/preview"
  ```

- [ ] As 5 rotas legadas respondem **404**.
- [ ] Os 4 campos legados respondem **400** em `POST /api/posts`.
- [ ] `GET /api/posts/designs` e `POST /api/posts/designs/preview` respondem
      **200**.
- [ ] Criar um post pelo editor v3 e confirmar que a arte é persistida com
      `designKey`/`designVersion` e que `title`/`ctaText` ficam vazios quando o
      dono não os preencheu (o feed público deriva de `designContent`).
- [ ] Agendamento continua disponível: `POST /api/posts/:id/schedule`,
      `POST /api/posts/:id/cancel-schedule` e `GET /posts/scheduled`
      respondem como antes.
- [ ] Nenhum erro 5xx novo no log de boot; o pool de render sobe só com o job
      v2 (Design v3).

#### Frontend (§10.5.2)

- [ ] Abrir o editor de posts no navegador: o **catálogo de designs** carrega
      (`GET /api/posts/designs`); nenhum erro no console; nenhum 404 em
      `/api/posts/templates`, `/api/posts/palettes`, `/api/posts/preview` ou
      `/api/posts/generate` na aba Network.
- [ ] Criar um post de barbearia **sem promoção**: a prévia não mostra bloco
      de promoção/combo/preço e a arte final também não.
- [ ] Criar um post de **LAW_FIRM**: a UI **não** mostra campos de preço,
      promoção nem validade; a arte final sai sem esses dados.
- [ ] Feed e perfil público: o post aparece com o texto do `designContent`
      (sem campo vazio e sem texto sintético).
- [ ] Editor sem serviço de rede: o retry aparece e o **rascunho não é
      perdido** ao reconectar.

### 10.6 Rollback (via tag)

| # | Camada | Ação | Efeito | Dado afetado? |
|---|---|---|---|---|
| 1 | Frontend | Reverter o deploy do front para `2b9f7b7` (ou `f24c090`) | Reabre o editor legado — **não** use se o back novo já estiver no ar (o back novo recusa os campos legados com 400) | Não |
| 2 | Backend | Reverter o deploy do back para `cb27a3b` (ou `pre-final-cleanup`) | As 5 rotas legadas e a aceitação dos campos legados voltam; o Design v3 continua disponível | Não |
| 3 | Migrations | **Nada a fazer** | As colunas são aditivas e nullable; o código antigo ignora `designKey`/`designVersion`/`designOverrides`/`designContent` | Não |
| 4 | Envs | Remover as 7 envs de IA do painel (depois do deploy, não antes) | Nenhum efeito no runtime novo | Não |

- [ ] Ordem padrão: **1 → 2** (front antes do back), porque o front legado
      precisa do back legado.
- [ ] **Nunca** `prisma migrate down`/`db push` para "voltar" as colunas: as
      migrations são aditivas e o código antigo funciona com elas.
- [ ] Registrar horário, motivo, commit/tag restaurado e evidência do smoke em
      cada rollback.

## 11. Módulo de Posts atrás de feature flag (2026-11-28)

> Seção nova, independente das seções históricas acima.
>
> **Escopo:** o módulo de Posts (Design v3) passa a ser **feature flag**,
> **desligado por padrão** em backend e frontend. **Nada é removido** (rotas,
> tabelas, contratos, arte e testes continuam no repositório) e **nenhuma
> migration** é necessária.
>
> Flags: `POSTS_ENABLED` (backend) e `VITE_POSTS_ENABLED` (build do front).
> Semântica **idêntica**: só o valor `"true"` liga; ausente/`"false"`/`"0"`/
> `"1"` mantêm **desligado**. No backend, valor inválido faz o boot falhar
> com mensagem explícita (a env aceita apenas `true`/`false`/`0`/`1`).
>
> Detalhes do comportamento por camada: [POST_SOCIAL.md](POST_SOCIAL.md)
> (backend) e `frontend/docs/POSTS-PERFIL-SOCIAL.md` (frontend).

### 11.1 Estado padrão (deploy sem ativar o módulo)

- [ ] Backend **sem** `POSTS_ENABLED` no painel (ou com `POSTS_ENABLED=false`):
      `/api/posts*` responde **404** (`code: "POSTS_DISABLED"`), o feed e as
      leituras públicas respondem **200 com lista vazia** e o cron de auto-post
      **não é agendado** (uma única linha de log info).
- [ ] Front **sem** `VITE_POSTS_ENABLED` no build (ou com `false`): o menu do
      painel **não** mostra "Posts", `/app/posts` redireciona, a rota pública
      `/saloes/:id/posts/:id` dá 404, o perfil público **não** tem a aba
      "Publicações" e a aba Network **não** mostra nenhuma requisição
      `/api/posts*` nem `/api/feed`.
- [ ] Nenhum post publicado deixa de existir: os posts antigos continuam no
      banco e no Cloudinary — apenas **não são expostos**.
- [ ] **Ordem sugerida no estado padrão:** subir o **frontend** (build com a
      flag desligada) **antes ou junto com** o backend. Um frontend **antigo**
      (que não conhece a flag) pediria `/api/posts*` e receberia 404 — o painel
      de posts dele ficaria com erro. Front novo + back antigo (ou as duas
      flags desligadas) não quebram nada.

### 11.2 Ativação do módulo (janela única, backend + front juntos)

> ⚠️ **Ligue as duas flags na MESMA janela de deploy.** Ligar só uma não
> quebra o produto (front ligado + back desligado = tela com 404 do servidor;
> front desligado + back ligado = zero requisição), mas deixa o módulo
> inutilizável até a segunda ponta subir.

- [ ] Janela combinada aprovada, com backup do banco e **release anterior
      localizável** (backend e frontend).
- [ ] **Backend**: `POSTS_ENABLED=true` no painel de variáveis do ambiente
      alvo; reiniciar as instâncias.
- [ ] **Frontend**: rebuild com `VITE_POSTS_ENABLED=true`
      (`VITE_POSTS_ENABLED=true npm run build`) e publicar o artefato.
- [ ] Ordem sugerida: subir o **backend** com a flag ligada → validar o smoke
      da API → subir o **frontend** com a flag ligada → validar o smoke do front.
- [ ] Smoke da API (flag **ligada**):
  - `GET /api/posts/designs?barbershopId=$SHOP` → **200**;
  - `POST /api/posts/designs/preview` → **200** (uma prévia real);
  - `POST /api/posts` → **201** e arte persistida;
  - `GET /api/feed` → **200** com os posts publicados.
- [ ] Smoke do front (flag **ligada**): o menu mostra "Posts"; `/app/posts`
      abre o editor; a prévia aparece; o perfil público mostra a aba
      "Publicações" e a grade com posts.
- [ ] Registrar horário, flags alteradas e evidências do smoke.

### 11.3 Rollback

| # | Camada | Ação | Efeito | Dado afetado? |
|---|---|---|---|---|
| 1 | Frontend | Rebuild com `VITE_POSTS_ENABLED=false` (ou remover a env) e republicar | O módulo some do front; o back ligado continua serving | Não |
| 2 | Backend | `POSTS_ENABLED=false` no painel + restart | `/api/posts*` volta a 404, feed público vazio, cron não agendado | Não |
| 3 | Migrations | **Nada a fazer** | A feature flag **não** usa migration | Não |

- [ ] Ordem padrão: **1 → 2** (front antes do back).
- [ ] **Nunca** `prisma migrate down`/`db push` para desligar o módulo: a
      flag é só configuração de runtime.
- [ ] Post já publicado continua no banco e no Cloudinary; religar a flag
      devolve tudo como estava.

---

## 12. Combos & Promoções + RLS das ofertas (2026-11-29)

> Seção nova, independente das seções históricas acima.
>
> **Escopo:** o sistema de **Combos e Promoções** (motor de preço no
> servidor, painel do dono, cupom/combo na agenda pública) e a camada de
> **RLS** das 5 tabelas de ofertas.
>
> **Este checklist não executa nada em produção.** Cada item é para o
> operador rodar no ambiente alvo, com backup e janela aprovados.
>
> **Referência de contrato:** [COMBOS_PROMOCOES.md](COMBOS_PROMOCOES.md)
> (backend) e `frontend/docs/agents/BUSINESS_RULES.md` (frontend).
>
> **Rollback por tag (§12.6.3):** tags existentes — backend
> `pre-final-cleanup` (`cb27a3b`) e `pre-legacy-removal` (`f5bf55b`);
> frontend `pre-final-cleanup` (`f24c090`) e `pre-legacy-removal` (`16d700e`).
> O trabalho desta leva **ainda não tem commit** (backend `a08963a`,
> frontend `83ab876` são o HEAD atual): **criar a tag de âncora antes do
> deploy**, sem `--force`.

### 12.1 As 4 migrations pendentes, na ordem

A leva atual traz **4 migrations pendentes**. A ordem é obrigatória (o
Prisma aplica pelo prefixo da pasta; a #4 depende da #3):

| Ordem | Migration | O que faz | Aditiva? |
|---|---|---|---|
| 1 | `20261122195537_add_post_design_v3` | `feed_posts.designKey VARCHAR(64)`, `feed_posts.designOverrides JSONB`, `feed_posts.designVersion INTEGER` — todas nullable | ✅ Sim — só `ADD COLUMN` nullable, sem `DROP` nem backfill (detalhe em §10.2) |
| 2 | `20261122220000_add_post_design_content` | `feed_posts.designContent JSONB` (nullable) | ✅ Sim — só `ADD COLUMN` nullable (detalhe em §10.2) |
| 3 | `20261129120000_add_combos_promotions_pricing` | Enums `PromotionState`/`PromotionScope`/`PromotionChannel`; **nova** tabela `appointment_items`; colunas novas em `vouchers` (nome, escopo, alvos, empilhamento, estado, dias, janela, 1º agendamento, profissionais, canais, soft delete, auditoria), `voucher_usages` (`cancelledAt`, `promotionSnapshot`) e `service_combos` (validade, duração, desconto %, profissionais, soft delete, auditoria); colunas de snapshot em `appointments` (`listPrice`, `discountAmount`, `totalPrice`, `comboId`, `promotionId`, `pricingSnapshot`…) + FKs | ⚠️ **Aditiva, com 1 relaxação**: `ALTER TABLE "vouchers" ALTER COLUMN "code" DROP NOT NULL` (ver o risco em §12.2.4) |
| 4 | `20261129130000_offers_rls` | `ENABLE` + `FORCE ROW LEVEL SECURITY` e a policy `tenant_isolation` em `service_combos`, `appointment_items`, `vouchers` (tenant direto) e `combo_items`/`voucher_usages` (tenant via `EXISTS` sobre `service_combos`/`vouchers`); `REVOKE` de `PUBLIC`/`anon`/`authenticated` | ✅ Sim — só DDL de policy/grants, sem `DROP`, sem backfill |

> A #3 é **100% aditiva** no sentido de não apagar nem reescrever dados:
> nenhuma coluna/tabela é removida, nenhum tipo de coluna existente muda e
> nenhuma linha é apagada. A **única** não-"add-only" é a relaxação de
> `vouchers.code` (NOT NULL → NULL), que é permissiva (aceita mais, não
> menos) e está detalhada em §12.2.4.

**Risco da #3 — reverter `vouchers.code` para `NOT NULL`:**

- O unique `(barbershopId, code)` (`vouchers_barbershopId_code_key`) **continua
  valendo**: no Postgres `NULL != NULL`, então várias **promoções automáticas
  (sem código)** por salão convivem sem colidir, e cupons **com** código seguem
  únicos por salão.
- **Reverter** (voltar a exigir `NOT NULL`) **só é seguro se não existir
  nenhuma promoção sem código**. Se existir, o
  `ALTER TABLE "vouchers" ALTER COLUMN "code" SET NOT NULL` **falha**; se for
  contornado com backfill, os códigos inventados podem **colidir** no unique
  por salão (e cupom duplicado quebra a aplicação da promoção).
- Como o projeto **não usa down migrations**, o revertimento é **manual** e
  **não faz parte do rollback por tag** (§12.6.3): o código antigo ignora as
  colunas novas e o RLS é permissivo para o papel com `BYPASSRLS`.
- **Antes do deploy**, rode a contagem de §12.2.4. Se der `> 0`, **não**
  prometa reversão do `code` no plano de rollback.

### 12.2 SQL somente leitura **ANTES** do deploy

Todas as queries abaixo são **somente leitura** (nenhuma altera dado). Rode
no banco alvo **antes** de aplicar qualquer migration e **anexe a saída** ao
relatório de deploy. Substitua `<API_ROLE>` pelo usuário do `DATABASE_URL` da
API se não for o papel da sessão corrente.

#### 12.2.1 Papel usado pela API (`rolsuper` / `rolbypassrls`)

```sql
-- Papel efetivo da API (usuário do DATABASE_URL)
SELECT current_user AS api_role,
       r.rolsuper,          -- superuser: ignora RLS
       r.rolbypassrls,      -- BYPASSRLS: ignora RLS
       r.rolcanlogin
  FROM pg_roles r
 WHERE r.rolname = current_user;

-- (opcional) todos os papéis com poder de ignorar a RLS
SELECT rolname, rolsuper, rolbypassrls
  FROM pg_roles
 WHERE rolsuper OR rolbypassrls
 ORDER BY rolname;
```

> ⚠️ **Leitura obrigatória do resultado:** com `rolsuper = true` **ou**
> `rolbypassrls = true`, a RLS **não é efetiva** para a API — o Postgres
> ignora a policy. Nesse caso o isolamento dos dados de ofertas é o da
> **camada de aplicação** (`assertTenantParam` → 403) e a RLS é só a segunda
> camada, que só passa a valer quando o papel da API deixar de ser
> superuser/BYPASSRLS.
>
> - [ ] Resultado anotado no relatório (`rolsuper`, `rolbypassrls`).
> - [ ] Se a API roda como superuser/BYPASSRLS: decidir **antes** do deploy
>      entre (a) criar um papel sem `BYPASSRLS` e apontar o `DATABASE_URL`
>      para ele, ou (b) registrar explicitamente que a RLS é inativa nesse
>      ambiente e que o isolamento depende dos guards da aplicação.
>      **Trocar o papel da API é mudança de infraestrutura** — não acontece
>      por causa deste checklist.

#### 12.2.2 `relrowsecurity` / `relforcerowsecurity` das tabelas de ofertas

```sql
SELECT c.relname,
       c.relrowsecurity,        -- RLS habilitado na tabela
       c.relforcerowsecurity,   -- RLS aplicado também ao dono da tabela
       pg_get_userbyid(c.relowner) AS owner
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public'
   AND c.relname IN ('service_combos','combo_items','vouchers',
                     'voucher_usages','appointment_items')
 ORDER BY c.relname;
```

- [ ] **Antes** da leva: `appointment_items` **ainda não existe** (é criada pela
      #3) e as outras 4 tabelas aparecem com `relrowsecurity = false` e
      `relforcerowsecurity = false` (as tabelas ainda não têm RLS).
- [ ] **Depois** da #4: as 5 linhas com `relrowsecurity = true` **e**
      `relforcerowsecurity = true` (ver §12.4).
- [ ] Se alguma linha vier `false` **depois** da #4: a migration não rodou
      nesse banco — **não** aplicar `prisma db push` para corrigir;
      investigar o histórico (`npx prisma migrate status`).

#### 12.2.3 Policies existentes (antes da #4)

```sql
SELECT tablename, policyname, permissive, roles, cmd
  FROM pg_policies
 WHERE schemaname = 'public'
   AND tablename IN ('service_combos','combo_items','vouchers',
                     'voucher_usages','appointment_items')
 ORDER BY tablename, policyname;
```

- [ ] Antes da #4: **0 linhas** (ou apenas policies de outra origem — nesse
      caso, registrar quais são, porque a #4 usa
      `IF NOT EXISTS` e **não** sobrescreve policy existente com o mesmo nome).

#### 12.2.4 Risco de `vouchers.code` (promoções sem código)

```sql
-- 1) a coluna está NOT NULL (antes da #3) ou nullable (depois)?
SELECT column_name, is_nullable, data_type
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'vouchers'
   AND column_name = 'code';

-- 2) promoções/cupons SEM código (promoções automáticas) — o que impede o revert
SELECT count(*)::int AS promocoes_sem_codigo
  FROM vouchers
 WHERE code IS NULL;

-- 3) por salão (para o plano de rollback, se houver)
SELECT "barbershopId", count(*)::int AS sem_codigo
  FROM vouchers
 WHERE code IS NULL
 GROUP BY 1
 ORDER BY 2 DESC;

-- 4) o unique (barbershopId, code) continua de pé?
SELECT indexname, indexdef
  FROM pg_indexes
 WHERE schemaname = 'public' AND tablename = 'vouchers'
   AND indexname = 'vouchers_barbershopId_code_key';
```

- [ ] `promocoes_sem_codigo` anotado. **`0` = revert do `code` é seguro**
      (ainda assim manual); **`> 0` = o revert do `code` está bloqueado**
      enquanto essas promoções existirem — registrar isso no plano de
      rollback (§12.6.3) e **não** prometer reversão automática.
- [ ] `vouchers_barbershopId_code_key` presente (unique por salão+código).

### 12.3 Aplicação das migrations (`prisma migrate deploy`)

Procedimento **igual** ao de §10.2 (uma única instância; as demais com
`RUN_MIGRATIONS=false`), com as 4 migrations desta leva:

```bash
# 0. estado ANTES (não altera nada)
npx prisma migrate status

# 1. aplicar — aplicar em produção/staging é decisão do OPERADOR;
#    esta entrega NÃO executa migrations fora dos bancos locais.
npx prisma migrate deploy

# 2. estado DEPOIS
npx prisma migrate status        # esperado: "Database schema is up to date!"

# 3. drift: histórico × schema (deve sair vazio)
npx prisma migrate diff \
  --from-url "$DATABASE_URL" --to-schema-datamodel --exit-code
```

- [ ] `npx prisma migrate status` antes: as **4** migrations da §12.1
      aparecem como **pending** (ou já aplicadas, se o ambiente já as recebeu).
- [ ] `npx prisma migrate deploy` executado em **uma única instância**
      (`RUN_MIGRATIONS=true` só nela).
- [ ] `npx prisma migrate status` depois: "Database schema is up to date!",
      **0 pending**.
- [ ] `npx prisma migrate diff --from-url … --to-schema-datamodel` sai
      **vazio** (sem drift).
- [ ] **Nunca** `prisma migrate down` nem `prisma db push` — o projeto não
      usa down migrations e `db push` em produção pode apagar coluna.

### 12.4 SQL somente leitura **DEPOIS** do deploy (`pg_policies`)

```sql
-- 1) policies das 5 tabelas de ofertas
SELECT tablename,
       policyname,
       permissive,
       roles,
       cmd,
       qual,
       with_check
  FROM pg_policies
 WHERE schemaname = 'public'
   AND tablename IN ('service_combos','combo_items','vouchers',
                     'voucher_usages','appointment_items')
 ORDER BY tablename, policyname;

-- 2) flags de RLS (todas devem estar true/true)
SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public'
   AND c.relname IN ('service_combos','combo_items','vouchers',
                     'voucher_usages','appointment_items')
 ORDER BY c.relname;
```

Leitura esperada do resultado:

| Tabela | `policyname` | `cmd` | `qual` (resumo) | `with_check` |
|---|---|---|---|---|
| `service_combos` | `tenant_isolation` | `ALL` | `barbershopId = NULLIF(current_setting('app.current_barbershop_id', true), '')::uuid` (com a cláusula de GUC vazio liberando) | `null` (o Postgres reusa o `USING`) |
| `appointment_items` | `tenant_isolation` | `ALL` | idem, `barbershopId` direto | `null` |
| `vouchers` | `tenant_isolation` | `ALL` | idem, `barbershopId` direto | `null` |
| `combo_items` | `tenant_isolation` | `ALL` | `EXISTS (SELECT 1 FROM service_combos sc WHERE sc.id = combo_items."comboId" AND sc."barbershopId" = …)` | `null` |
| `voucher_usages` | `tenant_isolation` | `ALL` | `EXISTS (SELECT 1 FROM vouchers v WHERE v.id = voucher_usages."voucherId" AND v."barbershopId" = …)` | `null` |

- [ ] **5 linhas** em `pg_policies` (1 por tabela), todas com
      `policyname = 'tenant_isolation'` e `cmd = 'ALL'`.
- [ ] As 3 tabelas com `barbershopId` direto citam a coluna; `combo_items` e
      `voucher_usages` usam `EXISTS` sobre `service_combos`/`vouchers`.
- [ ] `relrowsecurity = true` e `relforcerowsecurity = true` nas 5 tabelas.
- [ ] `with_check = null` é o esperado (sem `WITH CHECK` explícito, o
      Postgres reusa o `USING` para escrita — é isso que barra o insert
      cruzado de tenant).
- [ ] Reforçado no relatório: se o papel da API for superuser/BYPASSRLS
      (§12.2.1), **esta RLS não filtra nada** até o papel mudar — o
      isolamento efetivo continua nos guards da aplicação.

### 12.5 Smoke tests

Pré-requisitos: `$API` (base da API), `$TOKEN` (owner do salão `$SHOP`),
`$TOKEN_OUTRO` (owner de **outro** salão, `$SHOP_OUTRO`), `$SERVICE_1` e
`$SERVICE_2` (serviços do `$SHOP`), `$DATE` (data futura, formato
`YYYY-MM-DD`, dentro de 60 dias) e `$TIME` (hora de negócio, `HH:MM`, **com
horário livre na agenda** — a API valida disponibilidade e horário comercial).
Resposta de erro da API: `{ success:false, code, message, errors, correlationId }`.

#### 12.5.1 Criar combo e promoção

```bash
# Combo (≥2 serviços; preço calculado no servidor)
curl -s -X POST "https://$API/api/barbershops/$SHOP/combos" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"barbershopId":"'$SHOP'","name":"Smoke Combo","comboPrice":79.9,
       "items":[{"serviceId":"'$SERVICE_1'"},{"serviceId":"'$SERVICE_2'"}]}'

# Promoção/cupom de 10% (máximo 1 uso, para o teste de esgotamento)
curl -s -X POST "https://$API/api/barbershops/$SHOP/promotions" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Smoke Cupom","code":"SMOKE10","type":"PERCENT","value":10,
       "scope":"ALL","state":"ACTIVE","stackable":false,
       "startAt":"2026-11-29T00:00:00.000Z","endAt":"2026-12-31T23:59:59.000Z",
       "maxUses":1,"channels":["PUBLIC","OWNER"]}'
```

- [ ] `POST /combos` → **201** com `success:true` e `data.id` (uuid).
- [ ] `POST /promotions` → **201** com `success:true` e `data.id`.
- [ ] `GET /api/barbershops/$SHOP/combos` e `GET /api/barbershops/$SHOP/promotions`
      listam os dois registros criados.

#### 12.5.2 Agendar com cupom (preço no servidor)

```bash
curl -s -X POST "https://$API/api/appointments" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"barbershopId":"'$SHOP'","serviceId":"'$SERVICE_1'","couponCode":"SMOKE10",
       "customerName":"Smoke Cliente","whatsapp":"11988887777",
       "date":"'$DATE'","time":"'$TIME'"}'
```

- [ ] Resposta **201** com `discountAmount > 0`, `promotionCode: "SMOKE10"`
      e `totalPrice = listPrice - discountAmount`.
- [ ] `GET /api/appointments/<id>` devolve os mesmos valores (snapshot
      imutável) e `items` com as linhas do agendamento.

#### 12.5.3 Cupom esgotado → **409**

Repete o agendamento de §12.5.2 (o cupom tem `maxUses: 1` e já foi usado):

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST "https://$API/api/appointments" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"barbershopId":"'$SHOP'","serviceId":"'$SERVICE_1'","couponCode":"SMOKE10",
       "customerName":"Smoke Cliente 2","whatsapp":"11999998888",
       "date":"'$DATE'","time":"'$TIME'"}'
```

- [ ] HTTP **409** com `code: "PROMOTION_LIMIT_REACHED"` (esgotado) — **não**
      500 e **não** 400.
- [ ] Nenhum agendamento criado nessa tentativa e `usedCount` da promoção
      continua **1** (confirmar em `GET /api/barbershops/$SHOP/promotions`).
- [ ] **Atenção ao contrato:** a recusa com **409** acontece no
      **agendamento**. A *validação* do cupom
      (`POST /api/barbershops/$SHOP/offers/coupon`) responde **200** com
      `data.valid = false` e `data.reason = "Promoção esgotada"`; a *cotação*
      (`POST /api/barbershops/$SHOP/offers/quote`) responde **200** com o
      motivo em `rejectedPromotions[0].reason`. Nenhuma das duas devolve 409
      nem 500.

#### 12.5.4 Dono de outro salão → **403/404**

```bash
# Dono de OUTRO salão tentando escrever no $SHOP
curl -s -o /dev/null -w "%{http_code}\n" -X POST "https://$API/api/barbershops/$SHOP/combos" \
  -H "Authorization: Bearer $TOKEN_OUTRO" -H "Content-Type: application/json" \
  -d '{"barbershopId":"'$SHOP'","name":"IDOR","comboPrice":10,
       "items":[{"serviceId":"'$SERVICE_1'"},{"serviceId":"'$SERVICE_2'"}]}'

curl -s -o /dev/null -w "%{http_code}\n" -X POST "https://$API/api/barbershops/$SHOP/promotions" \
  -H "Authorization: Bearer $TOKEN_OUTRO" -H "Content-Type: application/json" \
  -d '{"name":"IDOR","code":"IDOR10","type":"PERCENT","value":10,"scope":"ALL",
       "state":"ACTIVE","startAt":"2026-11-29T00:00:00.000Z","endAt":"2026-12-31T23:59:59.000Z"}'

# Leitura de promoção de OUTRO salão (id salvo da criação em §12.5.1)
curl -s -o /dev/null -w "%{http_code}\n" \
  -H "Authorization: Bearer $TOKEN_OUTRO" \
  "https://$API/api/barbershops/$SHOP/promotions/$PROMO_ID"
```

- [ ] As três chamadas respondem **403** ou **404** — **nunca 200** e
      **nunca 500**.
- [ ] Nenhum dado do `$SHOP` (nome, código, preço) aparece na resposta.
- [ ] O mesmo vale para as demais rotas de ofertas (PATCH/DELETE/duplicate,
      `/offers/quote`, `/pricing/preview`, agendamento, fila e cancelamento).

#### 12.5.5 `LAW_FIRM` → **403 `OFFERS_NOT_AVAILABLE`**

```bash
# $TOKEN_LAW = owner de um salão com businessSegment = LAW_FIRM
curl -s -o /dev/null -w "%{http_code}\n" -X POST "https://$API/api/barbershops/$SHOP_LAW/combos" \
  -H "Authorization: Bearer $TOKEN_LAW" -H "Content-Type: application/json" \
  -d '{"barbershopId":"'$SHOP_LAW'","name":"LAW","comboPrice":10,
       "items":[{"serviceId":"'$SERVICE_1'"},{"serviceId":"'$SERVICE_2'"}]}'

curl -s -X POST "https://$API/api/barbershops/$SHOP_LAW/promotions" \
  -H "Authorization: Bearer $TOKEN_LAW" -H "Content-Type: application/json" \
  -d '{"name":"LAW","code":"LAW10","type":"PERCENT","value":10,"scope":"ALL",
       "state":"ACTIVE","startAt":"2026-11-29T00:00:00.000Z","endAt":"2026-12-31T23:59:59.000Z"}'
```

- [ ] HTTP **403** com `code: "OFFERS_NOT_AVAILABLE"` e
      `message: "Combos e promoções não estão disponíveis para este segmento"`.
- [ ] Front: a aba "Combos e Promoções" **não aparece** para `LAW_FIRM` e
      **nenhuma** requisição a `/combos`, `/promotions` ou `/offers*` sai do
      navegador (ver §12.6).

#### 12.5.6 `/api/posts*` → **404** com `POSTS_ENABLED` desligado

```bash
for r in "/api/posts/designs?barbershopId=$SHOP" "/api/posts" "/api/posts/design-sources"; do
  curl -s -o /dev/null -w "%{http_code} $r\n" -H "Authorization: Bearer $TOKEN" "https://$API$r"
done
```

- [ ] Todas respondem **404** com `code: "POSTS_DISABLED"` (flag **desligada**,
      §12.6).
- [ ] `GET /api/feed` responde **200** com lista vazia (posts antigos
      continuam no banco, só não são expostos).

### 12.6 Flags, ordem de deploy e rollback

#### 12.6.1 Flags — **desligadas por padrão**

| Flag | Onde | Valor padrão desta leva | Efeito com desligada |
|---|---|---|---|
| `POSTS_ENABLED` | Backend (painel de variáveis do ambiente alvo) | **ausente ou `false`** | `/api/posts*` → **404** `POSTS_DISABLED`; feed público vazio; cron de auto-post não agendado |
| `VITE_POSTS_ENABLED` | Frontend (build) | **ausente ou `false`** | Menu "Posts" não aparece; `/app/posts` redireciona; rota pública `/saloes/:id/posts/:id` → 404; nenhuma requisição `/api/posts*` sai do navegador |

> Semântica **idêntica** nas duas pontas: só o valor `"true"` liga;
> ausente/`"false"`/`"0"`/`"1"` mantêm **desligado**. Valor inválido no
> backend faz o **boot falhar** com mensagem explícita. Detalhes:
> §11 e [POST_SOCIAL.md](POST_SOCIAL.md).
>
> ⚠️ Esta leva **não liga** o módulo de Posts: as duas flags ficam
> **desligadas** e o deploy é o "estado padrão" (§11.1). Ligar as duas é uma
> janela separada (§11.2).

- [ ] `POSTS_ENABLED` **ausente ou `false`** no painel do ambiente alvo.
- [ ] Build do frontend feito **sem** `VITE_POSTS_ENABLED=true`.
- [ ] Nenhum `.env`/painel com a flag ligada "por accidento".

#### 12.6.2 Ordem de deploy (backend + frontend **na mesma janela**)

> Front novo + back antigo = o painel de ofertas chama rotas que não
> existem (404/erro na tela). Back novo + front antigo = o back serve as
> rotas novas, mas ninguém as usa (sem quebra, porém a functionality não
> aparece). Por isso os dois sobem **juntos**.

- [ ] Janela combinada aprovada, com backup **verificado** (restaurável) e
      pessoa de plantão para rollback.
- [ ] **Ordem sugerida**:
  1. aplicar as 4 migrations (§12.3) — **antes** de subir qualquer processo;
  2. conferir o SQL pós-deploy (§12.4);
  3. subir o **backend** novo;
  4. validar o smoke da API (§12.5);
  5. subir o **frontend** novo;
  6. validar o smoke do front (§12.5.5 e §12.6.1).
- [ ] `RUN_MIGRATIONS=true` em **uma** instância; `false` nas demais.
- [ ] `POSTS_ENABLED`/`VITE_POSTS_ENABLED` **permanecem desligadas** durante
      e depois desta janela.

#### 12.6.3 Rollback por tag

| # | Camada | Ação | Efeito | Dado afetado? |
|---|---|---|---|---|
| 1 | Frontend | Reverter o deploy do front para a tag de âncora (padrão: `pre-final-cleanup` = `f24c090`) | A UI de Combos/Promoções e o cupom/combo na agenda desaparecem | Não |
| 2 | Backend | Reverter o deploy do back para a tag de âncora (padrão: `pre-final-cleanup` = `cb27a3b`) | As rotas de ofertas param de existir; o Design v3 e o feed continuam como na tag | Não |
| 3 | Migrations | **Nada a fazer** | A #1/#2/#3/#4 são aditivas: o código antigo ignora `designKey`/`designContent`/`designOverrides`/`designVersion`, as colunas de snapshot e `appointment_items`; a RLS só **restringe** e o papel com `BYPASSRLS` não é afetado | Não |
| 4 | `vouchers.code` | **Nada a fazer** (reverter só é manual) | A coluna fica nullable; nada quebra. Reverter para `NOT NULL` é seguro **apenas** se `promocoes_sem_codigo = 0` (§12.2.4) | Não |

- [ ] Ordem padrão: **1 → 2** (front antes do back).
- [ ] **Nunca** `prisma migrate down`/`db push` para "voltar": as migrations
      são aditivas e o código antigo funciona com elas.
- [ ] Se a reversão manual do `vouchers.code` for exigida, ela é **fora** do
      rollback por tag: seguir o §12.2.4 e tratar a colisão de
      `(barbershopId, code)` antes de qualquer `SET NOT NULL`.
- [ ] Registrar horário, motivo, commit/tag restaurado e evidência do smoke em
      cada rollback.

### 12.7 Gates desta leva

- [ ] Backend: `npm run typecheck`, `npm run test:unit`,
      `npm run test:integration`, `npm run architecture:check`,
      `npm run docs:check` e `git diff --check` verdes.
- [ ] Frontend: `npm run typecheck`, `npm test`, `npm run lint:baseline`,
      `npm run build`, `npm run docs:check`, `npm run contract:check` e
      `git diff --check` verdes.
- [ ] E2E: `offers-owner.spec.ts` e `offers-public-coupon.spec.ts` (mockados,
      desktop+mobile) e `offers-real-backend.spec.ts` (opt-in
      `OFFERS_REAL_BACKEND=1`) verdes.
- [ ] Evidências anexadas: saída das queries de §12.2, §12.4, o smoke de
      §12.5 e o `git status` dos dois repositórios (sem commit).
