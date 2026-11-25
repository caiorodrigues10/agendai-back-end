# POST_DESIGN_SPEC — Gerador de posts por categoria (DesignSpec)

> **Fases 0, 1 e 2 concluídas no backend; Fase 3 entregue no frontend e no
> hardening do backend** (integração do editor, minimização de conteúdo
> restrito, proteção SSRF/preview e rollout por salão). Este documento descreve
> o contrato atual, o catálogo de 230 designs, o gate de publicidade, a
> persistência, os assets estáticos e o QA automatizado.

## 1. Objetivo e estado atual

O gerador transforma uma composição visual tipada + uma pele de segmento +
conteúdo explícito do dono em uma arte final determinística. O backend já
entrega:

- **10 famílias** de composição;
- **23 peles**, uma por segmento do enum Prisma;
- **230 designs** no catálogo (`10 × 23`);
- **3 formatos** por design (`square`, `portrait`, `story`);
- **690 renders** no QA da Fase 2 (`230 × 3`);
- **230 miniaturas estáticas** de 320 × 400 px;
- **23 folhas de contato** para revisão editorial, geradas e verificadas por
  metadados/hashes, sem abertura visual.

O catálogo atual tem **230 `active` e 0 `draft`**. O gate comercial é aplicado
no servidor: `LAW_FIRM` é o único segmento com
`advertisingRestricted: true` e recebe somente as **8 famílias informativas**
no catálogo público; suas 2 famílias comerciais continuam no arquivo gerado,
mas não são oferecidas.

## 2. Separação de responsabilidades

| Camada | Local | Papel |
|---|---|---|
| Layout | `src/modules/posts/templates/_design/layouts/` | Composição em código, posições fracionárias por formato e blocos condicionais |
| Família | `src/modules/posts/templates/_design/families.ts` | Identidade, par tipográfico, motivo, tratamento de foto, densidade e capacidade comercial |
| Design | `catalog.generated.json` + `spec.ts` | Entrada versionada e imutável do catálogo |
| Pele | `skins.ts` + `skins/<segment>.ts` | Paletas, tipografia preferida, ícones, vocabulário e fallback de foto |
| Conteúdo | `DesignData` | Textos, foto, logo, contatos, serviços, promoção e validade fornecidos pelo dono |
| Estilo | `DesignOverrides` | Cores, fonte, escala, alinhamento, visibilidade, fundo, logo, contatos, QR e nudge |
| API | `PostsController` + `posts.routes.ts` | Resolve segmento/gate no servidor, valida catálogo e persiste a escolha |
| Motor | `_engine/` + `shared/infra/worker/` | Medição de foto, fontes lazy, satori/sharp e pool de renderização |

### 2.1 Regra de ouro

**A arte contém somente conteúdo fornecido pelo dono.** Um bloco sem dado:

1. não renderiza;
2. não reserva espaço;
3. não recebe texto padrão;
4. não recebe serviço, preço, promoção, selo, validade, combo ou CTA inventado.

Os `slots` do design são apenas `suggestions` para o editor. Eles nunca entram
no render. Os serviços aceitam no máximo 8 itens; seus nomes e preços são
literalmente os enviados pelo dono.

Com dados sparse, o `resolve` conta apenas os blocos presentes/visíveis e
recompõe a composição:

- até 2 blocos: escala de texto `1,18` e densidade `airy`;
- 3–4 blocos: escala `1,08` e densidade `airy`;
- 5 ou mais: escala `1` e a densidade da família.

## 3. Contratos de dados

### 3.1 `DesignSpec`

`designSpecSchema` (Zod, `.strict()`) exige:

- `key`: identificador imutável `/^[a-z0-9-]{3,64}$/`;
- `version`: inteira entre 1 e 9999;
- `layoutId`: família registrada no motor;
- `segments`: ao menos um dos 23 segmentos;
- `variant`: paleta, par tipográfico, motivo, tratamento de foto e densidade;
- `editable`: mapa de limites e capacidades dos elementos;
- `status`: `active` ou `draft`;
- `promotional` e `commercialBlocks`: metadados usados pelo gate.

Limites: no máximo 40 slots e 64 elementos editáveis. Um design `draft` não é
oferecido no catálogo público nem aceito em preview/create/update.

### 3.2 `DesignData`

`designDataSchema` aceita somente:

| Campo | Limite |
|---|---:|
| `businessName` | 120 caracteres |
| `headline` | 200 caracteres |
| `highlight` | 60 caracteres |
| `tagline` | 160 caracteres |
| `cta` | 60 caracteres |
| `whatsapp` | 20 caracteres |
| `instagram` | 40 caracteres |
| `address` | 120 caracteres |
| `photoUrl` | 2048 caracteres |
| `logoUrl` | 10.000 caracteres |
| `services` | 8 itens; nome ≤80; preço ≥0 |
| `promo` | objeto discriminado, abaixo |
| `validUntil` | 40 caracteres |

### 3.3 Promoção literal do dono

`designPromoSchema` suporta `percent`, `money`, `from-to`, `free` e `custom`.
Os valores e os textos pertencem ao dono:

- `percent` exige `percent` (1–99);
- `money` exige `amount`;
- `from-to` exige `from` e `to`;
- `free` e `custom` exigem `promoLabel`;
- `promoLabel` e `promoUnit` são literais e opcionais nos demais tipos.

O render nunca acrescenta `OFF`, `GRÁTIS`, `de`, `por`, `sob consulta` ou outro
rótulo comercial. O tipo `from-to` usa a seta neutra `R$ 80 → R$ 55`; qualquer
conector textual precisa vir em `promoLabel`/`promoUnit`.

### 3.4 `DesignOverrides`

O estilo persistido é `.strict()` e tem no máximo **8 KB** (`8 × 1024` bytes,
medidos após JSON stringify). Inclui:

- `colors`: `bg`, `panel`, `accent`, `text`;
- `fontPair`, `textScale` (`0,6–1,6`) e `align`;
- `visible` e `nudge` por id estável;
- `background`: `color`, `gradient` ou `photo`;
- `logo`, `contacts` e `qr`;
- pares tipográficos: `montserrat-inter`, `playfair-poppins`, `bebas-oswald`,
  `dmserif-poppins`, `anton-barlow` e `playfair-barlow`.

Anton e Barlow Condensed são TTF estáticos OFL no mesmo diretório das demais
fontes. O par `anton-barlow` é usado pelas famílias de foco da Fase 2.

## 4. Formatos e geometria

| Formato | Canvas | Proporção |
|---|---:|---:|
| `square` | 1080 × 1080 | 1:1 |
| `portrait` | 1080 × 1350 | 4:5 |
| `story` | 1080 × 1920 | 9:16 |

Os layouts posicionam blocos por frações do canvas e recalculam a pilha para
cada formato. O texto usa `templates/_engine/fit.ts` para estimar linhas,
reduzir a tipografia e truncar com elipse dentro da caixa. A auditoria geométrica
do QA lê `data-design-id` nas primitivas e verifica:

- caixas totalmente dentro do canvas;
- ausência de colisão entre blocos;
- altura suficiente para o texto estimado;
- nenhum bloco comercial em dados mínimos;
- QR e logo dentro dos próprios limites.

## 5. Famílias da Fase 2

| Família | Par tipográfico | Motivo | Foto | Densidade | Comercial por natureza |
|---|---|---|---|---|---|
| Dourado escuro | Anton + Barlow Condensed | linhas | full | full | não |
| Split claro | Montserrat + Inter | diagonal | cutout | airy | não |
| Pôster promo | Bebas Neue + Oswald | dots | none | full | **sim** |
| Editorial | Playfair Display + Barlow Condensed | frame | cutout | airy | não |
| Neon e vidro | Anton + Barlow Condensed | dots | duotone | airy | não |
| Vale-presente | DM Serif Display + Poppins | texture | none | full | **sim** |
| Retrô e vintage | Playfair Display + Poppins | texture | none | full | não |
| Foto cheia com cartão | Montserrat + Inter | none | full | airy | não |
| Geométrico colorido | Bebas Neue + Oswald | diagonal | none | full | não |
| Tipográfico mínimo | DM Serif Display + Poppins | lines | none | airy | não |

O catálogo deriva **um design por família e segmento**. A chave segue o padrão
`<segmento-slug>-<familia>`, por exemplo `barbershop-ouro-escuro` e
`law-firm-tipografico-minimo`.

## 6. Peles e fallback de stock

As 23 peles cobrem todos os segmentos:

`BARBERSHOP`, `HAIR_SALON`, `BEAUTY_STUDIO`, `NAIL_STUDIO`,
`LASH_BROW_STUDIO`, `AESTHETICS`, `SPA`, `PETSHOP`, `MAKEUP_STUDIO`,
`PHYSIOTHERAPY`, `NUTRITION`, `PSYCHOTHERAPY`, `VETERINARY`, `CAR_WASH`,
`AUTO_REPAIR`, `PHOTO_STUDIO`, `TATTOO_PIERCING`, `COACHING`,
`PRIVATE_CLASSES`, `TECH_SUPPORT`, `HOME_SERVICES`, `LAW_FIRM` e `OTHER`.

Cada pele possui 3 paletas, par tipográfico preferido, biblioteca de ícones,
vocabulário de sugestões e uma base de fallback de foto. O registro possui
**69 chaves físicas (`<segmento>-a|-b|-c`)**, em
`src/modules/posts/templates/assets/stocks/gen/`:

- 69 JPEG de 1080 × 1350 px;
- 12.654.158 bytes no total;
- 69 SHA-256 globais distintos;
- 69 dHash globais distintos;
- manifesto `manifest.json` com arquivo, bytes, hash e dimensões.

Os 69 arquivos atuais são transformações determinísticas de seis artes editoriais
legadas; eles garantem isolamento de bytes e fallback funcional, mas não são
fotografia semântica específica de cada segmento. A curadoria/licença e a
substituição por arte específica permanecem no rollout editorial da Fase 3.

A variante é escolhida deterministicamente por `designKey + formato`; a mesma
combinação sempre recebe a mesma arte. O motor procura o arquivo exato em
`stocks/gen/` e, em caso de ausência, degrada explicitamente para `-a`. O QA
falha se o preflight encontrar falta/divergência de asset ou se uma família com
tratamento de foto terminar sem a camada JPEG, portanto a degradação silenciosa
do stock não é aceita como QA verde.

## 7. Gate central de publicidade

O gate usa exclusivamente a flag `advertisingRestricted` da configuração do
segmento; não há `if (segment === "LAW_FIRM")` espalhado pelo gerador.

Quando `advertisingRestricted === true`:

1. o catálogo público não oferece `poster-promo` nem `vale-presente`;
2. `minimizeDesignData` remove promoção e validade e reduz serviços a
   nome/ícone **antes de qualquer persistência ou renderização** (o mesmo
   objeto minimizado alimenta a chave de cache);
3. `resolveDesign` reforça o gate no layout (blocos comerciais não renderizam
   nem reservam espaço);
4. a arte final não contém preço, promoção ou validade — serviços aparecem
   somente como nome/área de atuação.

A minimização é aplicada em **create e update**: qualquer atualização visual
de um post de design regrava o `designContent` já minimizado, mesmo quando o
corpo não trouxe `designContent` (invariante do contexto restrito).

Todos os limites do controller usam o helper canônico
`isAdvertisingRestricted(segment)`; não existe comparação explícita com
`LAW_FIRM` no gerador. O gate atua no catálogo, na persistência e na arte
publicada: o `designContent` gravado já chega minimizado (serviços sem preço,
sem promoção e sem validade), então a chave de cache e o JSON do post nunca
guardam dado comercial de segmento restrito.

No estado atual, somente `LAW_FIRM` é restrito. O resultado é **10 active /
0 draft no arquivo**, com **8 designs públicos** para esse segmento.

## 8. Pipeline de renderização

`resolveDesign({design, skin, overrides, data, format, photoZone})` é puro e
devolve `{layers, warnings, meta}`:

1. escolhe a paleta da pele e aplica overrides;
2. garante contraste **AA (≥4,5:1)** de texto, destaque e texto secundário
   contra fundo e painel, ajustando a cor quando necessário e emitindo warning;
3. sanitiza os textos do dono e respeita os limites do elemento;
4. aplica visibilidade, nudge, escala, alinhamento e recomposição sparse;
5. escolhe a foto: upload do dono → fallback do segmento → nenhuma;
6. monta somente os blocos presentes;
7. registra as famílias de fonte efetivamente usadas.

`buildDesignSpec` executa dois passos quando há foto. O primeiro encontra a
zona de texto; `measurePhotoZone` calcula sua luminância; o segundo calcula o
scrim necessário para 4,5:1. Falha de medição usa o scrim padrão e não quebra
o render.

A chave de cache é estável e inclui `designKey`, `version`, formato, flag de
publicidade, overrides e dados do dono em JSON com chaves ordenadas.

## 9. Primitivas

As primitivas em `_design/primitives/` mantêm ids estáveis e `data-design-id`
para auditoria geométrica:

- `headline` e `text` com fit/limites;
- `services-list`;
- `promo-badge`;
- `valid-until`;
- `tagline`;
- `cta` e contatos;
- `logo` com upload ou monograma e placa automática de contraste;
- `qr` com matriz real gerada por `qrcode`;
- formas, badges, ícones e divisores.

O QR usa o destino exato do dono e não passa pelo sanitizer de glifos de
display. `logo` e QR respeitam os limites do próprio box, evitando bounds
negativos e colisão com o nome do negócio.

## 10. API

A feature continua atrás da flag `POST_DESIGN_V3` (`.env.example` documenta
`0` como off). Com a global em `1`, `POST_DESIGN_V3_BARBERSHOP_IDS`
opcional restringe o rollout a uma allowlist de salões (vazia = todos). As
rotas usam os middlewares existentes de autenticação, permissão, assinatura e
RLS.

| Rota | Contrato |
|---|---|
| `GET /posts/designs?barbershopId=` | Segmento lido no servidor; lista designs `active` permitidos para o segmento; ETag SHA-256, `Cache-Control: private, no-cache` e suporte a `If-None-Match`/304 |
| `GET /posts/design-thumbnails/:file` | Miniatura estática pública, JPEG, ETag do hash, 304 condicional e `Cache-Control: public, max-age=31536000, immutable` |
| `POST /posts/designs/preview` | Body `.strict()` com `barbershopId`, `designKey`, `designVersion?`, `format?`, `overrides?` e `data?`; JPEG de 540 px, warnings e suggestions |
| `POST /posts` | Aceita `designKey?`, `designVersion?`, `designOverrides?` e `designContent?`; valida segmento, status e gate antes do render |
| `PATCH /posts/:id` | Atualiza os campos enviados de design; sem campo de design não toca nas colunas |

As três rotas novas de design estão registradas no OpenAPI e no golden
`src/tests/contract/openapi.golden.json`. A validação Zod continua sendo a
fonte de erro 400 da aplicação; o schema Fastify documenta o mesmo contrato.

### Contrato de "feature desligada" (404)

Fora do rollout — `POST_DESIGN_V3=0`, ou allowlist preenchida com o salão
fora — **todas** as rotas de design respondem **404** com
`{ success: false, message: "Rota não encontrada", code: "DESIGN_V3_DISABLED" }`:

| Rota | Comportamento off |
|---|---|
| `GET /posts/designs` | 404 |
| `GET /posts/design-thumbnails/:file` | 404 (aceita `?barbershopId=`; a URL emitida no catálogo traz o salão em escopo) |
| `POST /posts/designs/preview` | 404 |
| `POST /posts` com campos de design | 404 |
| `PATCH /posts/:id` com campos de design | 404 |

Nunca 400/500: o gerador é invisível fora do rollout. O frontend só entra em
modo "design desligado" com 404 e trata 5xx/rede como transitório (retry
mantendo o rascunho). O código `DESIGN_V3_DISABLED` distingue "gerador
desligado" de "recurso inexistente" (ex.: post apagado no update). Com a
allowlist vazia, `POST_DESIGN_V3=1` libera todos os salões (regra global do
gate). A matriz é coberta por `postsDesignV3.spec.ts` (controller) e
`postsDesignV3.routes.spec.ts` (HTTP real com as rotas registradas).

A logo do salão fora da allowlist ou falha de carga **nunca derruba o post**:
o render degrada para o monograma e um `logger.warn` estruturado registra
apenas `barbershopId`, `source`, `host` e `reason` — nunca a URL completa.

`designOverrides` e `designContent` exigem uma chave efetiva: create sem
`designKey` e update de post legado sem design salvo são recusados com 400. No
update, chave/versão são resolvidas uma única vez e a mesma versão é usada no
render e na persistência. Editar a mesma chave preserva a versão salva (R2);
trocar de chave usa a versão mais recente da nova chave. Um update sem
`designKey` revalida o design já salvo contra segmento, status e gate atuais.

A precedência da logo é `designContent.logoUrl` → logo do salão no servidor →
`designOverrides.logo.src` → monograma. O conteúdo do dono é persistido
separadamente do estilo.

No caminho de design, `designContent` é a fonte canônica de headline e CTA.
Quando o dono envia explicitamente os campos legados `title`/`ctaText`, eles
são normalizados para `designContent.headline`/`designContent.cta` e persistidos
com a arte. O título e o CTA default do modelo legado nunca são usados como
fallback: um update não pode introduzir texto ou CTA sintético na arte.

## 11. Persistência

As colunas são opcionais e aditivas, preservando posts legados:

```sql
-- 20261122195537_add_post_design_v3
ALTER TABLE "feed_posts" ADD COLUMN "designKey" VARCHAR(64),
ADD COLUMN "designOverrides" JSONB,
ADD COLUMN "designVersion" INTEGER;

-- 20261122220000_add_post_design_content
ALTER TABLE "feed_posts" ADD COLUMN "designContent" JSONB;
```

`designVersion` conserva a versão em que o post nasceu: uma atualização futura
do catálogo não altera a versão salva. Os prefixos das migrations são únicos e
estritamente posteriores ao maior prefixo anterior.

As quatro colunas são nullable e aditivas, preservando posts legados. O
controller usa a mesma seleção de chave/versão para policy, render e persistência.
`designContent` enviado substitui o objeto inteiro; omitido no update preserva
o valor anterior. As migrations aditivas foram aplicadas com
`prisma migrate deploy` nos bancos locais de desenvolvimento (`agendai`) e de
testes (`agendai_db`); o `prisma migrate status` ficou "Database schema is up
to date!" em ambos. `prisma db push` não foi usado.

## 12. Catálogo gerado

Comando:

```bash
npx tsx scripts/posts/build-catalog.ts \
  --qa-report tmp/design-qa/report.json \
  --failed tmp/design-qa/failed-designs.json
```

Regras:

- sempre 10 famílias × 23 segmentos = 230 entradas;
- chaves únicas;
- **fail-closed:** sem QA válido (caminho ausente/inválido, relatório parcial,
  gate diferente de 10 bits, arte acima de 400 KiB ou SHA duplicado) TODAS as
  entradas ficam `draft` — o catálogo nunca é promovido por omissão;
- um design reprovado no QA fica `status: "draft"`;
- drafts não são oferecidos publicamente;
- o catálogo público oferece uma versão por chave (a mais recente); versões
  antigas permanecem endereçáveis para posts que preservam a versão salva.

Artefato: `src/modules/posts/templates/_design/catalog.generated.json`.

| Métrica | Valor |
|---|---:|
| Entradas | 230 |
| Active | 230 |
| Draft | 0 |
| JSON compacto | 225.033 bytes |
| Arquivo formatado | 377.893 bytes |

### 12.1 Contagem por segmento

| Segmento | Active | Draft | Oferta pública |
|---|---:|---:|---:|
| `BARBERSHOP` | 10 | 0 | 10 |
| `HAIR_SALON` | 10 | 0 | 10 |
| `BEAUTY_STUDIO` | 10 | 0 | 10 |
| `NAIL_STUDIO` | 10 | 0 | 10 |
| `LASH_BROW_STUDIO` | 10 | 0 | 10 |
| `AESTHETICS` | 10 | 0 | 10 |
| `SPA` | 10 | 0 | 10 |
| `PETSHOP` | 10 | 0 | 10 |
| `MAKEUP_STUDIO` | 10 | 0 | 10 |
| `PHYSIOTHERAPY` | 10 | 0 | 10 |
| `NUTRITION` | 10 | 0 | 10 |
| `PSYCHOTHERAPY` | 10 | 0 | 10 |
| `VETERINARY` | 10 | 0 | 10 |
| `CAR_WASH` | 10 | 0 | 10 |
| `AUTO_REPAIR` | 10 | 0 | 10 |
| `PHOTO_STUDIO` | 10 | 0 | 10 |
| `TATTOO_PIERCING` | 10 | 0 | 10 |
| `COACHING` | 10 | 0 | 10 |
| `PRIVATE_CLASSES` | 10 | 0 | 10 |
| `TECH_SUPPORT` | 10 | 0 | 10 |
| `HOME_SERVICES` | 10 | 0 | 10 |
| `LAW_FIRM` | 10 | 0 | 8 |
| `OTHER` | 10 | 0 | 10 |

A diferença entre `LAW_FIRM` e os demais segmentos é intencional: as duas
famílias comerciais continuam `active` no arquivo para versionamento, mas o
gate não as oferece publicamente.

## 13. QA automatizado da Fase 2

Comando:

```bash
npx tsx scripts/posts/qa-designs.ts
npx tsx scripts/posts/qa-designs.ts --segment=BARBERSHOP
```

O QA renderiza os 230 designs nos 3 formatos e **repete cada um dos 690
renders**, comparando os bytes completos. Ele valida, sem abrir visualmente as
imagens:

- preflight dos 69 stocks: presença, JPEG, dimensões, bytes, SHA-256 e dHash;
- fallback de foto efetivamente composto (MIME JPEG esperado);
- dimensões e MIME exatos;
- arte final ≤400 KiB;
- caixas dentro do canvas e sem colisão;
- texto estimado dentro da caixa;
- contraste AA nas cores resolvidas;
- ausência de texto/bloco comercial inventado;
- dados mínimos;
- gate `advertisingRestricted` (serviços sem preço, promoção e validade
  removidos);
- determinismo byte a byte;
- unicidade SHA-256 global;
- diversidade dHash dentro do mesmo segmento/formato (gate de 10 bits).

### 13.1 Resultado da execução final

| Métrica | Resultado |
|---|---:|
| Renders esperados / realizados | 690 / 690 |
| Falhas | **0** |
| SHA-256 únicos | **690 / 690** |
| dHash únicos globais | 502 |
| Distância dHash mínima no mesmo segmento/formato | **14 bits** |
| Limite mínimo configurado (gate) | **10 bits** |
| Maior arte | 386.814 bytes (≤ 400 KiB) |
| Volume total dos 690 renders | 93.466.983 bytes |
| Renders com gate `advertisingRestricted` | 30 (10 designs `LAW_FIRM` × 3) |
| Duração | 367.361 ms |

Há 66 grupos globais de colisão dHash. Eles são informativos pela regra
adotada: o gate de diversidade é aplicado entre alternativas no mesmo
segmento/formato, enquanto saída SHA-256 byte a byte idêntica entre designs
continua sendo falha. Nenhuma saída byte a byte idêntica permanece.

O relatório é a **única** entrada aceita pelo gerador de catálogo: sem
`--qa-report`/`--failed` válidos, ou com relatório parcial, gate diferente de
10 bits, SHA duplicado ou arte acima de 400 KiB, todas as 230 entradas ficam
`draft` (fail-closed — o catálogo nunca é promovido por omissão).

Artefatos:

- `tmp/design-qa/report.json`;
- `tmp/design-qa/failed-designs.json` (vazio na execução final);
- `tmp/contact-sheets/*.jpg` (23 folhas);
- `tmp/contact-sheets/index.json`.

As 23 folhas somam 5.084.698 bytes e possuem 23 SHA-256 distintos. Foram
geradas e validadas por metadados/hash; não foram abertas visualmente.

## 14. Miniaturas estáticas

Comando:

```bash
npx tsx scripts/posts/build-thumbnails.ts
```

Cada design recebe uma fixture editorial determinística (nunca dados de
cliente) no formato `portrait`:

| Métrica | Valor |
|---|---:|
| Miniaturas | 230 |
| Chaves de design únicas | 230 |
| Arquivos únicos | 230 |
| Dimensões | 320 × 400 px |
| Formato | JPEG |
| Total dos arquivos | 3.540.983 bytes |
| Manifesto | 79.284 bytes |

O SHA-256 de cada arquivo faz parte do nome (`<sha256>.jpg`), e o manifesto
mapeia `designKey`, versão e segmento para arquivo, tamanho e dimensões. O
serviço aceita somente hashes conhecidos do manifesto, resolve entradas por
`designKey + version` e as serve com política imutável de cache e 304
condicional.

## 15. Testes e validações

| Arquivo | Cobertura principal |
|---|---|
| `_design/spec.spec.ts` | Schema da promoção, 230 entradas, chaves, uma família por segmento, R1 e drafts |
| `_design/resolve.spec.ts` | 3 formatos, regra de ouro, sparse, contraste, truncamento/fit, nudge, determinismo, foto, QR e gate |
| `_design/contentPolicy.spec.ts` | Minimização `LAW_FIRM`: promo/validade removidos, serviços só nome/ícone, parse fail-closed |
| `_design/contrast.spec.ts` | Escala de scrim (teto 0,8), focal vertical/horizontal, mapeamento zona↔recorte e null sem foto |
| `_design/renderDesign.e2e.spec.ts` | 3 famílias × BARBERSHOP × 3 formatos, dimensões, bytes, MIME, hashes, cache key e preview 540 |
| `controllers/postsDesignV3.spec.ts` | Flag, catálogo/ETag, R1, preview, create/update, `designContent`, minimização em update, chave/versão, gate e thumbnail immutable/304 |
| `services/designThumbnails.spec.ts` | 230 entradas, existência, dimensões, bytes e SHA-256 das miniaturas |
| `_engine/image.spec.ts` | Carga/processamento do fallback local em `stocks/gen`, allowlist/Cloudinary e bloqueio HTTP/loopback/data-URI |
| `services/postStockImages.spec.ts` | 69 chaves/variantes físicas, manifesto, JPEG 1080 × 1350 e hashes únicos |
| `shared/services/secureImageLoader.spec.ts` | SSRF: IPv4/IPv6 privados, metadata, redirect, 5 MB, magic bytes, deadline de body/decode |
| `services/postBroadcastService.spec.ts` | Broadcast sem `fetch` global: só `loadSecureExternalImage` e URL `https:` |
| `scripts/posts/qa-policy.spec.ts` | QA confiável só com 690 renders, gate 10 bits, SHA único e arte ≤400 KiB (fail-closed) |

Validação final (última execução: 2026-11-24, esta entrega):

```text
NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck   OK
npx vitest run --exclude "src/tests/integration/**"        OK (383 arquivos / 3.787 testes)
npx tsx scripts/posts/qa-designs.ts                        OK (690/690; Hamming mín 14; maior arte 386.814 B)
npx tsx scripts/posts/verify-thumbnails.ts                 OK (230/230; 0 órfãos)
npm run docs:check                                        OK
git diff --check                                          OK
```

Validação histórica da entrega anterior:

```text
npm run typecheck                         OK (heap de 4 GB)
npm run test:unit                         OK (374 arquivos / 3.705 testes)
npm run test:integration                  OK (33 arquivos / 282 testes; 1 ignorado)
npm run build                             OK
npm run docs:check                        OK
npm run architecture:check                OK (0 erros; 113 avisos)
npm run audit:portuguese                  OK
npx prisma validate                       OK
npx prisma migrate status                 OK (dev e teste atualizados)
```

## 16. Pendências da Fase 3

1. ~~**Integração frontend:**~~ entregue: catálogo, miniaturas, preview com
   debounce/`AbortController`, retry vs feature-off e persistência do
   `designContent` no fluxo do editor (`PostEditor.tsx` + `designReducer` com
   limites por campo e teto de 8 KB).
1a. ~~**Divisão do `PostEditor.tsx`:**~~ entregue: 1566 → 546 linhas, com o
   fluxo legado em `legacy/` e hooks (`usePostFields`, `useLegacyExtras`,
   `useLegacyPreview`, `useMediaUpload`, `usePostSave`, `usePostDraft`,
   `usePostTemplates`) e tipos/constantes em `postEditorShared.tsx`, sem
   mudança de comportamento.
1b. ~~**Baseline de lint:**~~ entregue: `npm run lint:baseline` fixo em
   514 warnings / 0 erros (`scripts/lint-warnings-baseline.json` intocado).
1c. ~~**Integridade miniatura ↔ catálogo ↔ manifesto:**~~ entregue:
   `designThumbnailIntegrity` (+ spec que falha na divergência) e
   `scripts/posts/verify-thumbnails.ts` (230 designs, 0 ausentes, 0 hashes
   divergentes, 0 órfãos).
1d. ~~**Contrato de feature desligada:**~~ entregue: ver
   [§10 Contrato de "feature desligada" (404)](#contrato-de-feature-desligada-404)
   — backend 404 + `DESIGN_V3_DISABLED` em todas as rotas e frontend que
   distingue 404 (modo desligado) de 5xx/rede (retry com rascunho).
1e. ~~**Log estruturado de logo bloqueada:**~~ entregue: `loadExternalImageUrl`
   e `materializeLogoSource` registram `barbershopId`/`source`/`host`/`reason`
   sem expor a URL; logo fora da allowlist degrada para o monograma sem falhar
   o post.
2. **Editor nível 2:** arrastar/redimensionar de verdade; hoje a persistência
   oferece `nudge` e escala por elemento.
3. **Revisão visual humana:** as imagens e as 23 folhas de contato foram
   validadas por dimensões, bytes e hashes, mas não foram abertas nesta
   entrega. É necessária a aprovação visual editorial antes do rollout.
4. **Rollout operacional:** habilitação controlada de `POST_DESIGN_V3` (flag
   global + allowlist por salão), execução de `prisma migrate deploy` em cada
   ambiente e monitoramento de cache/latência.
5. **Curadoria do stock:** validar licença e substituir as 69 transformações
   editoriais por artes realmente específicas de cada segmento antes do
   rollout público.
6. **Telemetria de produto:** medir catálogo → preview → create → publicação e
   rejeições por segmento/formato.
7. **Versionamento histórico:** o runtime e as miniaturas já endereçam
   `designKey + version`, mas o gerador do catálogo ainda publica somente a
   versão 1. Definir retenção, coexistência e migração de versões antigas.
8. **Hardening de logo no fluxo legado:** o broadcast de arte e o carregador
   externo já exigem `loadSecureExternalImage` (HTTPS, allowlist, 5 MB, magic
   bytes, deadline); o update genérico do salão ainda aceita URL externa de
   logo sem esse caminho.
9. **Metadados de pele:** `preferredFontPair` e `allowedLayouts` ainda são
   metadados sem efeito runtime; os 230 designs também publicam `slots: {}`.
   O editor deve usar `vocabulary` como fonte atual de sugestões.
10. ~~**Política de dados restritos:**~~ entregue: `minimizeDesignData`
    minimiza o `designContent` na persistência (create e update) e na chave de
    cache para segmentos com `advertisingRestricted`.
