# Checklist de deploy — compartilhamento `/s/salon/:id` + grade 4:5

> **Status: RASCUNHO histórico para revisão — nenhum passo de deploy deste checklist foi executado.**
> **Nota de estado (2026-11-27):** o rollout `price-split` e o gate por
> allowlist do Design v3 foram encerrados no backend. O modelo especial não
> faz mais parte do catálogo e o Design v3 está sempre disponível; as linhas
> históricas de PR abaixo não descrevem o contrato vigente.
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

## 10. Remoção do gerador legado de posts (2026-11-28)

> Seção nova, independente das seções históricas acima. Não há migration, não
> há mudança de schema e não há backfill.

### 10.1 Gates antes do deploy

- [ ] Contrato OpenAPI revisado: `npm run contract:openapi:update` (o golden
      perde as 5 rotas legadas e o schema `designOptions` do body).
- [ ] `npm run typecheck`, `npm run typecheck:design`, `npm run test:unit`,
      `npm run test:integration`, `npm run build`, `npm run architecture:check`,
      `npm run docs:check` e `git diff --check` verdes.
- [ ] Frontend Design v3 **já implantado** antes do backend: a auditoria
      textual confirmou que o frontend não chama as 5 rotas legadas nem envia
      `templateKey`, `paletteKey`, `designOptions` ou `priceSplit`.
- [ ] `npx prisma migrate status` continua "up to date": a entrega **não**
      adiciona migration e **não** remove coluna.
- [ ] Sem segredo novo em painel/repo. As envs de IA de posts
      (`AI_PROVIDER_ORDER`, `GEMINI_API_KEY`, `GEMINI_MODEL`,
      `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`,
      `DEEPSEEK_API_KEY`) podem ser **removidas do painel** depois do deploy —
      a API não as lê mais. `OPENAI_API_KEY` continua válida para o spike de OCR.

### 10.2 Smoke pós-deploy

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
  curl -s -X POST "https://<API>/api/posts" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"barbershopId\":\"$SHOP\",\"type\":\"announcement\",\"templateKey\":\"agenda-aberta\"}" \
    | head -c 200   # success:false + mensagem citando "templateKey"

  # 200/201: caminho Design v3 continua funcionando
  curl -s -o /dev/null -w "%{http_code} GET /api/posts/designs\n" \
    -H "Authorization: Bearer $TOKEN" "https://<API>/api/posts/designs?barbershopId=$SHOP"
  ```

- [ ] Criar um post pelo editor v3 e confirmar que a arte é persistida com
      `designKey`/`designVersion` e que `title`/`ctaText` ficam vazios quando o
      dono não os preencheu (o feed público deriva de `designContent`).
- [ ] Agendamento continua disponível: `POST /api/posts/:id/schedule`,
      `POST /api/posts/:id/cancel-schedule` e `GET /api/posts/scheduled`
      respondem como antes.
- [ ] Nenhum erro 5xx novo no log de boot; o pool de render sobe só com o job
      v2 (Design v3).

### 10.3 Rollback

- [ ] **Reverter o deploy do backend** (release anterior) é suficiente: não há
      migration nem dado gravado por esta entrega que impeça o revert.
- [ ] Se o frontend precisar do backend antigo, o caminho é reverter o
      **frontend** para a versão anterior — mas isso reabre o editor legado,
      que é justamente o que a entrega fecha. Preferir forward-fix.
- [ ] **Nunca** rodar `prisma migrate down`/`db push` para "voltar" as colunas
      legadas: elas nunca saíram do schema.
