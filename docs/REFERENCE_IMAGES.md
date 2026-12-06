# Imagens de referência (appointments)

Cliente anexa fotos de referência (unha, cabelo, tatuagem, pet, veículo, foto do
problema) **no agendamento** — tanto na agenda pública quanto no painel do dono.

O recurso é **sempre opcional**: um agendamento sem imagens é um agendamento
normal. Falha no upload **nunca** impede o agendamento.

- Fonte única da política: [`src/shared/segments/referenceImagesPolicy.ts`](../src/shared/segments/referenceImagesPolicy.ts)
- Módulo: [`src/modules/appointments/referenceImages/`](../src/modules/appointments/referenceImages)
- Migration: `prisma/migrations/20261129140000_appointment_reference_images/migration.sql`

---

## 1. Decisão de arquitetura: upload pelo backend (multipart)

**Opção escolhida: (a) upload via backend multipart** —
`POST /api/barbershops/:barbershopId/reference-images/upload`.

**Por quê (e por que não preset assinado do Cloudinary):**

| Critério | Backend multipart (escolhido) | Preset assinado |
|---|---|---|
| Remoção de EXIF/GPS | ✅ servidor re-encoda com `sharp` (`rotate()` + `strip()`) | ❌ o browser enviaria o arquivo cru ao Cloudinary |
| Validação real (magic bytes, tipo, px) | ✅ antes de gravar | ❌ só no backend, depois do upload |
| Credencial no browser | ❌ nenhuma | ⚠️ `upload_preset` exposto |
| SSRF / URL de terceiro | ❌ impossível (aceita só `multipart` local) | ❌ exigiria bloqueio de URL no preset |
| Custo sem validação | ✅ arquivo recusado **antes** de subir | ❌ asset órfão no storage |
| Complexidade | multipart já usado no projeto (logo do salão) | fluxo direto + reconciliação |

A conversão de HEIC exigiria pipeline adicional no servidor; como não existe
conversor no monorepo, **HEIC é recusado** com mensagem clara
(`REFERENCE_IMAGE_UNSUPPORTED_FORMAT`) e a API expõe `heicSupported: false`.

---

## 2. Política por segmento (23 segmentos — fonte única)

A tabela viva é `REFERENCE_IMAGES_SEGMENT_POLICY`. O front **não duplica** essa
tabela: ele pergunta `GET /barbershops/:barbershopId/reference-images/config` e
renderiza o bloco só quando `enabled === true` — **sem espaço reservado** quando
o recurso está desligado.

### ON por padrão (14)

| Segmento | Rótulo exibido ao cliente |
|---|---|
| `BARBERSHOP` | Foto do corte que você quer |
| `HAIR_SALON` | Fotos do cabelo que você gosta |
| `NAIL_STUDIO` | Referências de unha |
| `LASH_BROW_STUDIO` | Fotos de cílios e sobrancelhas |
| `BEAUTY_STUDIO` | Fotos do resultado que você quer |
| `AESTHETICS` | Fotos do procedimento que você quer |
| `SPA` | Fotos do massagem que você prefere |
| `MAKEUP_STUDIO` | Fotos da maquiagem e do penteado |
| `PETSHOP` | Foto do seu pet |
| `VETERINARY` | Foto do pet e do problema |
| `CAR_WASH` | Foto do estado do veículo |
| `PHOTO_STUDIO` | Fotos de referência de estilo |
| `TATTOO_PIERCING` | Fotos da tatuagem e do piercing |
| `TECH_SUPPORT` | Foto do problema ou do equipamento |

### OFF (9)

`AUTO_REPAIR`, `COACHING`, `PRIVATE_CLASSES`, `HOME_SERVICES`, `PHYSIOTHERAPY`,
`NUTRITION`, `PSYCHOTHERAPY`, `LAW_FIRM`, `OTHER`.

Nesses segmentos:

- a UI **não renderiza** o bloco (nenhum espaço reservado);
- a API recusa o upload com **403 `REFERENCE_IMAGES_NOT_AVAILABLE`**;
- o dono **não consegue ligar** o recurso (a API recusa o `PATCH /settings`
  com o mesmo 403) — a chave do dono não sobrepõe uma política sensível.

### Chave do dono

`Barbershop.referenceImagesEnabled` (`Boolean?`):

- `null` → **herda** o padrão do segmento;
- `true` → ligado explicitamente;
- `false` → desligado explicitamente (o bloco some, mas a API aceita a
  configuração — só recusa o upload enquanto estiver desligado).

---

## 3. Limites (fonte única: `REFERENCE_IMAGES_LIMITS`)

| Limite | Valor |
|---|---|
| Imagens por agendamento | **5** |
| Bytes por imagem | **5 MB** (`5242880`) |
| Formatos aceitos | `jpeg`, `png`, `webp` (HEIC recusado) |
| MIME types aceitos | `image/jpeg`, `image/png`, `image/webp` |
| Legenda opcional | **140** caracteres |
| Dimensão máxima por lado | **6000 px** |
| TTL da URL assinada | **300 s** (5 min) |

Validação do arquivo (`validateReferenceImage`):

1. **magic bytes** — o tipo real vem do conteúdo, nunca do `Content-Type` nem da
   extensão;
2. **decode com `sharp`** — arquivo corrompido é recusado;
3. **dimensões** — > 6000 px em qualquer lado é recusado;
4. **re-encode** — `sharp(...).rotate().strip()`: remove **EXIF e GPS** e
   normaliza a orientação;
5. **nome do arquivo é ignorado** — o `public_id` é gerado pelo servidor
   (`agendaja/{barbershopId}/reference-images/{uuid}`).

**SSRF / URL de terceiro:** a rota só aceita `multipart` com arquivo local.
Não existe campo de URL no contrato — não há como o cliente apontar o backend
para um recurso externo.

---

## 4. Privacidade e LGPD

- Storage **privado**: `type: authenticated` no Cloudinary. O asset **nunca**
  aparece em perfil público, feed ou Posts.
- O banco guarda **apenas o `publicId`** — nenhuma URL permanente.
- A leitura gera uma **URL assinada de curta duração** (300 s) sob demanda.
- Aviso de privacidade exibido no formulário do cliente:
  *"As imagens são vistas só pelo salão e apagadas depois do atendimento."*
- Remoção pelo **dono** (`DELETE /appointments/:id/reference-images/:imageId`).
- **Ordem de remoção: storage primeiro, banco depois.** Se o storage falhar, a
  linha **permanece** para o cron reprocessar (nada fica órfão invisível).

### Retenção

| Situação | Quando é removida |
|---|---|
| Cancelamento do agendamento | Imediata (público e painel) |
| Órfã (enviada, nunca anexada) | `REFERENCE_IMAGES_ORPHAN_TTL_HOURS` (padrão **24 h**) |
| Agendamento concluído | `REFERENCE_IMAGES_RETENTION_DAYS` após a conclusão (padrão **90 dias**) |

O cron `referenceImagesCleanup` (`17 * * * *`, `America/Sao_Paulo`) roda de hora
em hora com lock distribuído (`withCronLock`) + registro `CronRun`. É
**idempotente**: 404 no storage conta como sucesso; falha na remoção **não**
marca a linha — a próxima execução tenta de novo.

---

## 5. API

### Público (cliente na agenda)

| Método | Rota | Descrição |
|---|---|---|
| `POST` | `/api/barbershops/:barbershopId/reference-images/upload` | Upload multipart (1 arquivo) |
| `DELETE` | `/api/barbershops/:barbershopId/reference-images/:id` | Remove uma imagem **PENDING** (o cliente desistiu) |
| `GET` | `/api/barbershops/:barbershopId/reference-images/config` | Config (decide se o bloco aparece) |

### Painel

| Método | Rota | Guard | Descrição |
|---|---|---|---|
| `PATCH` | `/api/barbershops/:barbershopId/reference-images/settings` | dono | Chave do dono (`enabled: boolean \| null`) |
| `POST` | `/api/appointments/reference-images/upload` | staff | Upload multipart pelo painel |
| `GET` | `/api/appointments/:id/reference-images` | staff | Galeria com URLs assinadas |
| `DELETE` | `/api/appointments/:id/reference-images/:imageId` | dono | Remoção (LGPD) |

### Sessão de upload

O backend gera `uploadSessionId` (UUID) + `uploadToken` (segredo). O token
**não** é persistido em claro — só o `sha256` vai para o banco.

Posse provada por **sessão OU telefone**: para anexar uma `PENDING`, o
agendamento precisa trazer `referenceImageIds` **e**
`referenceImageUploadSessionId`, e a imagem precisa:

- estar `PENDING`;
- pertencer ao **mesmo salão**;
- ter o token da sessão correspondente (hash comparado em tempo constante) **ou**
- o mesmo telefone do agendamento.

Qualquer outro caso → a imagem é ignorada (não derruba o agendamento) e o
agendamento é criado sem ela.

### Anexar no agendamento

`POST /api/appointments/public` (ou o equivalente do painel) aceita:

```jsonc
{
  "referenceImageIds": ["uuid-1", "uuid-2"],          // ≤ 5
  "referenceImageUploadSessionId": "uuid-da-sessao"
}
```

O vínculo acontece **na mesma transação** do agendamento
(`createAppointmentAtomic`) — não há janela em que a imagem fica órfã de um
agendamento já criado. O motor de preço e o snapshot de preço **não são
tocados**.

### Erros

| Código | Status | Quando |
|---|---|---|
| `REFERENCE_IMAGES_NOT_AVAILABLE` | 403 | Segmento/salão não aceita referências |
| `REFERENCE_IMAGE_TOO_LARGE` | 413 | Arquivo > 5 MB |
| `REFERENCE_IMAGE_UNSUPPORTED_FORMAT` | 400 | Formato/tipo real não aceito (inclui HEIC) |
| `REFERENCE_IMAGE_CAPTION_TOO_LONG` | 400 | Legenda > 140 caracteres |
| `REFERENCE_IMAGE_INVALID_SESSION` | 400/403 | Sessão/token inválido |
| `REFERENCE_IMAGE_UPLOAD_FAILED` | 400/503 | Falha de leitura ou de storage |
| `REFERENCE_IMAGE_RATE_LIMITED` | 429 | Limite de PENDINGS por salão/telefone |
| `REFERENCE_IMAGE_FORBIDDEN` | 403 | Quem não é dono tentou mudar a chave |
| `REFERENCE_IMAGE_EMPTY` | 400 | multipart sem arquivo |

### Rate limit

- **Por IP**: 10/min na rota pública (`PUBLIC_UPLOAD_RATE_LIMIT_MAX`).
- **Por salão**: PENDINGS acumulados — teto em `MAX_PENDING_REFERENCE_IMAGES_PER_SHOP`.
- **Por telefone**: PENDINGS acumulados — teto em `MAX_PENDING_REFERENCE_IMAGES_PER_PHONE`.
- **Painel**: 30/min (`STAFF_UPLOAD_RATE_LIMIT_MAX`).

---

## 6. Env

| Variável | Padrão | Papel |
|---|---|---|
| `REFERENCE_IMAGES_RETENTION_DAYS` | `90` | Dias entre a conclusão e a remoção |
| `REFERENCE_IMAGES_ORPHAN_TTL_HOURS` | `24` | Sobrevivência da órfã |
| `REFERENCE_IMAGES_SIGNED_URL_TTL_SECONDS` | `300` | Validade da URL assinada |

Nenhuma credencial nova: o storage usa o mesmo Cloudinary já configurado
(`CLOUDINARY_*`).

---

## 7. Operação

### Como desligar o recurso

1. **Por salão (recomendado)**: `PATCH /api/barbershops/:id/reference-images/settings`
   com `{"enabled": false}` — o bloco some do formulário e o upload passa a ser
   recusado com 403. É reversível (`{"enabled": null}` volta a herdar o segmento).
2. **Por segmento**: editar `REFERENCE_IMAGES_SEGMENT_POLICY` (muda para todos
   os salões do segmento) e publicar uma migration de código.

### Diagnóstico

- `GET /api/barbershops/:id` já devolve `referenceImages` (config resolvida) —
  é o jeito mais rápido de conferir o que o front vai ver.
- A auditoria de mudança de chave grava `AuditLog` com a ação
  `REFERENCE_IMAGES_SETTINGS_UPDATED`.
- O cron grava o resultado em `CronRun`.

### RLS

A tabela `appointment_reference_images` usa a política `tenant_isolation`
canônica (`barbershopId` da sessão) com `FORCE ROW LEVEL SECURITY`. A tabela
precisa de `NOBYPASSRLS` para que a política valha de verdade — o usuário da
aplicação **não** pode ser superusuário nem ter `BYPASSRLS`.

---

## 8. Verificação real

```bash
npm run verify:reference-images            # Cloudinary real (credenciais do .env)
npm run verify:reference-images -- --mock-storage   # adaptador simulado
```

O script (`scripts/verify-reference-images.ts`):

1. gera **2 imagens pequenas em memória** (com `sharp` — nenhuma imagem é
   aberta por humano);
2. sobe o **app Fastify real** contra o Postgres local;
3. confere a **config pública** (rótulo por segmento);
4. faz **2 uploads multipart públicos** (sessão única de upload);
5. agenda **com imagens** (2 `ATTACHED`) e **sem imagens** (recurso opcional);
6. lista a **galeria do dono** (URLs assinadas) e **baixa** uma delas;
7. **cancela** o agendamento e confirma que a imagem sumiu do banco e do
   storage (Cloudinary: o asset responde 404);
8. **limpa todos os dados de teste** (banco + storage), inclusive em caso de
   falha.

Sem credencial do Cloudinary, o script cai no **adaptador simulado** e avisa
no stdout que **o Cloudinary real NÃO foi exercitado**.

> **Armadilha de DI (regressão real):** o runtime é `tsx`/esbuild, que **não
> emite metadata de decorator**. Toda dependência **de classe** precisa de
> `@inject(Classe)` explícito no construtor — sem isso o tsyringe injeta
> `undefined` e a rota só quebra em runtime (500). O teste de integração
> *"DI: o container resolve os use cases com TODAS as dependências injetadas"*
> trava esse comportamento.

---

## 9. Fixture de demonstração (showcase)

O seed de demonstração (`npm run prisma:seed:demo-showcase`) pode anexar
**imagens de referência** aos agendamentos dos 7 negócios com pasta em
`exemplos/` (8 imagens): uma âncora em atendimento **concluído** e ~30–40% dos
agendamentos **futuros** (`CONFIRMED`/`CHECKED_IN`) da janela hoje+3 dias, com
1..3 referências cada. Detalhes em
[`DEMO_SHOWCASE.md`](./DEMO_SHOWCASE.md#imagens-de-referência-fase-opcional).

Diferenças em relação ao **caminho do produto** (que valida/re-encoda com
`sharp`):

| | Produto (upload do cliente) | Fixture do showcase |
|---|---|---|
| Leitura do arquivo | multipart + validação (`magic bytes`, `sharp`, re-encode sem EXIF/GPS) | **bytes opacos** (`fs.readFile`) — **nenhum decode/medição local** |
| Dimensões | medidas no servidor | **opcionais**, da **resposta do provedor** (0 quando o Cloudinary não devolve) |
| Linha | nasce `PENDING` e vira `ATTACHED` no agendamento | nasce **`ATTACHED`** (agendamento concluído **ou futuro** do próprio tenant) |
| Asset | um asset por upload | **um asset por linha**: o `public_id` deriva do **id da linha** (`referenceImageFixturePublicId(shopId, rowId)`) — linhas antigas de plano compartilhado são **migradas** para o asset da própria linha; legados órfãos **e assets da fixture sem linha viva** (listados no namespace `…/d1a0b030-` via `listPrivateObjectIds`) só são apagados depois da confirmação global e da checagem global de linha viva |
| Idempotência | — | **pelo banco**: id de linha determinístico e checagem antes de ler/enviar (linhas com `deletedAt` **não** são ressuscitadas) |
| `--refresh` | — | fase **roda** (a linha é recriada no banco); **quando os ids se repetem**, o storage **não recebe bytes novos**: pré-checagem `getPrivateObjectInfo` reutiliza o asset existente (contador `reused`) — "already exists" do provedor também = sucesso |

O storage é o mesmo: asset **privado** (`type: authenticated`), banco guarda só
o `publicId` e a leitura usa **URL assinada** de curta duração. As extensões
usadas pela fixture — `getPrivateObjectInfo` (pré-checagem de reuso) e
`listPrivateObjectIds` (reconciliação de assets órfãos, com paginação da Admin
API) — ficam em um **adaptador exclusivo do showcase**
(`scripts/demoShowcaseCloudinaryStorage.ts`): o contrato de produção
`IPrivateImageStorage` e o `ReferenceImageDeletionService` não são alterados.

No cancelamento real, o produto marca a linha `DELETED`, preenche `deletedAt` e
remove o asset da própria linha. A fixture **não desfaz** esse estado: o
agendamento `CANCELLED` e a linha apagada permanecem terminais em seed/refresh.
A cobertura futura pode ser completada por outro agendamento/linha; restaurar
o mesmo atendimento exige purge explícito e novo seed, nunca limpar
`deletedAt` manualmente.

---

## 10. Arquivos

| Camada | Caminho |
|---|---|
| Política (23 segmentos) | `src/shared/segments/referenceImagesPolicy.ts` |
| Rotas | `src/modules/appointments/referenceImages/referenceImages.routes.ts` |
| Controller | `src/modules/appointments/referenceImages/ReferenceImageController.ts` |
| Use cases | `src/modules/appointments/referenceImages/useCases/` |
| Services | `src/modules/appointments/referenceImages/services/` |
| Repository | `src/modules/appointments/referenceImages/{repositories,infra/repositories}/` |
| Cron | `src/shared/infra/cron/referenceImagesCleanup.cron.ts` |
| Migration | `prisma/migrations/20261129140000_appointment_reference_images/migration.sql` |
| Integração (Cloudinary mockado) | `src/tests/integration/referenceImages.integration.spec.ts` |
| Verificação real | `scripts/verify-reference-images.ts` |
| Fixture do showcase | `src/shared/utils/demoShowcaseReferenceImages.ts` (+ spec) |
| Contrato OpenAPI | `src/tests/contract/openapi.golden.json` |
