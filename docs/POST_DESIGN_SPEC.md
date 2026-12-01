# POST_DESIGN_SPEC — Gerador de posts por categoria (DesignSpec)

> **Fases 0, 1 e 2 concluídas no backend; Fase 3 entregue no frontend e no
> hardening do backend** (integração do editor, minimização de conteúdo
> restrito e proteção SSRF/preview). Em 2026-11-27 o Design v3 foi ativado
> permanentemente no backend: não há flag global, allowlist de salão nem
> estado "feature desligada". Em 2026-11-28 o **gerador legado foi removido
> fisicamente**: rotas, renderer SVG v1, catálogo de templates/paletas, IA de
> posts e assets exclusivos saíram do runtime; as colunas legadas continuam no
> schema para leitura/migração. Este documento descreve o contrato atual, o
> catálogo aditivo de 322 designs, o gate de publicidade, a persistência, os
> assets estáticos e o QA automatizado.

## 1. Objetivo e estado atual

O gerador transforma uma composição visual tipada + uma pele de segmento +
conteúdo explícito do dono em uma arte final determinística. O backend já
entrega:

- **14 famílias** de composição: 10 legadas e 4 do lote A;
- **23 peles**, uma por segmento do enum Prisma;
- **322 entradas versionadas** no catálogo (`14 × 23`), sendo 230 legadas e 92
  aditivas do lote A;
- **3 formatos** por design (`square`, `portrait`, `story`);
- **1.932 renders** no QA v5 (966 completos + 966 realistas;
  `322 × 3` por perfil);
- **1.380 hashes legados** comparados por `designKey + format + profile` contra
  o baseline v4 rastreável;
- **322 miniaturas estáticas** de 320 × 400 px, preservadas de forma aditiva;
- **8 folhas de contato do lote A** para revisão editorial, geradas e
  verificadas por metadados/hashes; a aprovação visual/editorial humana
  completa continua pendente.

O catálogo atual tem **230 `active` e 92 `draft`**. As 92 entradas novas não
são públicas até a aprovação humana. O Design v3 está disponível para todos os
salões: criação e edição visual usam o motor v3, e a miniatura continua
protegida pelo status `active`. O gate comercial é aplicado no servidor:
`LAW_FIRM` é o único segmento com `advertisingRestricted: true` e recebe
somente as **8 famílias informativas legadas** no catálogo público; suas 2
famílias comerciais legadas e `ticket-servicos` continuam no arquivo
versionado, mas não são oferecidas.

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

O frontend envia o campo `percent` — por exemplo,
`{ kind: "percent", percent: 20 }` — e nunca `value`. O schema JSON da rota
mantém o `oneOf` discriminado, mas declara os campos comuns em todas as
variantes: assim o `removeAdditional` do AJV não apaga `percent` ao avaliar as
outras formas. Promoção inválida, inclusive `{ kind: "percent", value: 20 }`,
responde **400** e não alcança o renderer.

Prévia, criação e atualização compartilham o mesmo `designDataJsonSchema`
(`data` na prévia, `designContent` no create/update), então o contrato é
idêntico nas três rotas: a cobertura HTTP valida os 5 kinds com **200**
(prévia + campo intacto no renderer), **201** (`POST /posts` + `designContent`
persistido) e **200** (`PATCH /posts/:id` + persistido), e cada kind sem o
campo obrigatório responde **400** sem chamar o renderer nem gravar.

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

No schema JSON da rota, `background` é um `oneOf` por variante e segue o mesmo
padrão da promoção: o conjunto comum (`color`, `stops`, `angle`, `url`,
`focal`, `overlay`) é declarado em todas as variantes para o `removeAdditional`
do AJV não aparar campos. Entrada malformada — `stops` num fundo `color`,
`gradient` sem `stops`, `photo` sem `url` — chega intacta ao Zod `.strict()` e
responde **400** sem renderer; antes da correção o payload era reduzido em
silêncio para 200.

Anton e Barlow Condensed são TTF estáticos OFL no mesmo diretório das demais
fontes. O par `anton-barlow` é usado pelas famílias de foco da Fase 2.

### 3.5 Contrato de entrada × contrato de render

O conteúdo do dono (`designDataSchema`) e o objeto que o motor recebe
(`designRenderDataSchema`) são **dois contratos diferentes**:

| | `designDataSchema` (entrada) | `designRenderDataSchema` (render) |
|---|---|---|
| Onde vale | rotas HTTP (`designPreviewBodySchema`, `createPostSchema`, `updatePostSchema`) | `designPreview`, `buildDesignPostImage`, `minimizeDesignData` |
| `businessName` | ≤ 120 | sem teto (vem de `barbershops.name`, coluna de 200) |
| `photoUrl` | ≤ 2.048 | sem teto (vira `data:` URI baixada pelo servidor) |
| `logoUrl` | ≤ 10.000 | sem teto (vira `data:` URI baixada pelo servidor) |
| Demais campos | idênticos | idênticos |
| Chave desconhecida | 400 (`.strict()`) | 400 (`.strict()` preservado) |

Motivo: o servidor completa o payload do dono com valores **gerados por ele**
(o nome do salão, a logo e a foto baixadas e convertidas em `data:` URI, que
passam de 10.000 caracteres). Revalidar esse objeto com o contrato de ENTRADA
aplicava ao servidor o teto que existe para proteger a entrada do cliente.

Regressão corrigida em 2026-11-28 (bug do editor "Criar post"): a prévia
respondia **400 "Dados inválidos"** com
`errors: [{ "field": "logoUrl", "message": "String must contain at most 10000 character(s)" }]`
(também `businessName`, para salões com nome > 120) porque o objeto de render
era revalidado com `designDataSchema`. A camada que rejeitava era o **Zod do
controller** (`designPreview`), não o hook `rejectLegacyPostFields`, não o
`assertNoLegacyPostFields` e não o AJV da rota — o corpo enviado pelo frontend
passava inteiro pelas três camadas anteriores.

Cobertura: `spec.spec.ts` fixa a separação entrada × render e
`src/tests/integration/designPreview.integration.spec.ts` roda a rota real
(app Fastify + Postgres) com o payload inicial do frontend → 200 e com campo
legado → 400.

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

## 6. Peles e stock de apoio curado

As 23 peles cobrem todos os segmentos:

`BARBERSHOP`, `HAIR_SALON`, `BEAUTY_STUDIO`, `NAIL_STUDIO`,
`LASH_BROW_STUDIO`, `AESTHETICS`, `SPA`, `PETSHOP`, `MAKEUP_STUDIO`,
`PHYSIOTHERAPY`, `NUTRITION`, `PSYCHOTHERAPY`, `VETERINARY`, `CAR_WASH`,
`AUTO_REPAIR`, `PHOTO_STUDIO`, `TATTOO_PIERCING`, `COACHING`,
`PRIVATE_CLASSES`, `TECH_SUPPORT`, `HOME_SERVICES`, `LAW_FIRM` e `OTHER`.

Cada pele possui 3 paletas, par tipográfico preferido, biblioteca de ícones,
vocabulário de sugestões e uma base de fallback de foto. O contrato do
diretório canônico `src/modules/posts/templates/assets/stocks/gen/` é o
seguinte:

- exatamente 69 chaves físicas (`<segmento>-a|-b|-c`) e os mesmos 69
  filenames `<chave>.jpg`;
- JPEG real de 1080 × 1350 px, com bytes não nulos dentro de limites sane;
- 69/69 SHA-256 globais distintos, calculados dos bytes presentes;
- `manifest.json` v2 consistente com os arquivos, em ordem determinística;
  cada entrada contém `name`, `sha256`, `bytes` e `origin: procedural-v2`;
- ausência do mosaico quadriculado do gerador anterior, verificada pelo gate
  automático da §6.1.

O conjunto canônico é **support art procedural-v2**, gerado pelo próprio
projeto com HTML/SVG/CSS e ícones Lucide (ISC); não é um banco de fotos de
terceiros nem uma transformação gerada em runtime. O pacote
`agendai-support-art.zip` foi extraído fora do repositório e inspecionado como
dado. `scripts/generate-support-art.mjs` foi lido antes do uso, mas não foi
executado: os 69 JPEG foram copiados byte a byte para `stocks/gen/`.

Os 69 arquivos anteriores foram preservados, sem apagamento, em
`src/modules/posts/templates/assets/stocks/_legacy/`. Eles contêm o mosaico
procedural v1 e as molduras herdadas e servem apenas como baseline do gate
antimosaico/editorial.

O pacote canônico tem **69/69 SHA-256 únicos**, 3.048.370 bytes no total e
arquivos individuais entre 36.488 e 60.154 bytes. A unicidade global de dHash
dos stocks não é exigida: a medição final encontrou **59/69 dHash únicos e 9
grupos duplicados** (19 arquivos). Isso é intencional; a integridade byte a byte
fica coberta pelos SHA-256, e o gate de diversidade continua sendo aplicado
por segmento/formato nos renders finais.

### 6.1 Geração retirada e fluxo de validação/manifesto

`scripts/posts/build-stock-fallbacks.ts` deixou de ser um gerador. O antigo
mosaico procedural, derivado das seis artes editoriais legadas, foi retirado:
o script não lê as imagens legadas, não sintetiza ou transforma JPEG, não
apaga nem move assets e não modifica bytes de imagem. A ferramenta valida o
diretório e mantém apenas o manifesto como saída.

Comandos, executados na raiz do backend:

```bash
# valida os 69 JPEG e reescreve somente gen/manifest.json
npx tsx scripts/posts/build-stock-fallbacks.ts

# somente valida; exige manifesto idêntico ao derivado dos arquivos
npx tsx scripts/posts/build-stock-fallbacks.ts --check
```

Antes de gravar qualquer manifesto, a ferramenta exige:

1. presença, nome exato e quantidade exata dos 69 arquivos;
2. JPEG decodificável, assinatura JPEG, 1080 × 1350 px e bytes sane;
3. SHA-256 calculado do arquivo e unicidade global dos 69 hashes;
4. ausência do padrão de mosaico calibrado abaixo;
5. manifesto existente consistente, no modo `--check`.

O fluxo é **fail-closed**: qualquer divergência impede a gravação do
manifesto. A serialização não contém timestamp nem caminho absoluto, de modo
que os mesmos arquivos produzem sempre o mesmo `manifest.json`.

#### Gate antimosaico calibrado

O detector divide a imagem em blocos de 32 px. Cada bloco é amostrado por uma
grade interna 8×8 e recebe a luminância média (0..255). Para cada par de
blocos vizinhos horizontal/vertical, mede-se o salto absoluto da média. O
arquivo é reprovado quando mais de **25%** dos pares ultrapassa **6** níveis.
Blocos parciais na borda, sem a grade interna 8×8 completa, não recebem
luminância artificial; suas arestas permanecem no denominador, mas não
representam um salto medido.

Calibração medida nos dois conjuntos completos:

| Conjunto | Mínimo | Mediana | Máximo | Gate de 25% |
|---|---:|---:|---:|---|
| `gen/` — procedural-v2 | 7,06% | 10,22% | 19,21% | 69/69 passam |
| `_legacy/` — procedural-v1 | 25,29% | 31,40% | 66,98% | 69/69 falham |

Na execução final do QA v4, o preflight do conjunto canônico mediu média de
**11,83%** e máximo de **19,21%** de vizinhos acima do limiar de 6/255, com
69/69 arquivos aprovados.

`scripts/posts/stock-assets.spec.ts` fixa essa regressão: o pacote novo passa
e cada um dos 69 legados falha. O mesmo preflight é executado por
`qa-designs.ts` antes dos 966 renders.

#### Ausência de moldura embutida

`skins.ts` e `families.ts` só resolvem, respectivamente, o slug do stock e o
tratamento de foto; nenhum layout amostra ou pressupõe cartão, pílula ou
recorte *baked* no JPEG. Todos os painéis, pílulas e molduras são desenhados
pelas primitivas dos layouts. O script do pacote foi inspecionado: suas três
cenas são *spotlights*, grade de ícones/cartão central e faixas diagonais, sem
a moldura branca do template legado. Portanto a troca do fundo remove a
duplicação sem exigir correção de layout.

A variante é escolhida deterministicamente por `designKey + formato`; a mesma
combinação sempre recebe a mesma arte. O motor procura o arquivo exato em
`stocks/gen/` e, em caso de ausência, degrada explicitamente para `-a`. O QA
falha se o preflight encontrar falta/divergência de asset ou se uma família com
tratamento de foto terminar sem a camada JPEG, portanto a degradação silenciosa
do stock não é aceita como QA verde.

O registro canônico das 69 chaves vive em
`src/modules/posts/templates/_engine/stocks.ts` e é a **única allowlist** do
motor: `designStockFileNames()` devolve `null` para qualquer chave fora do
registro e `loadStockBytes()` então recusa com `PhotoError`. O motor nunca
resolve um arquivo arbitrário em disco — a raiz de `stocks/` (18 JPGs legados)
não é mais procurada.

### 6.2 Licença e atribuição

- As artes do conjunto curado são do projeto e sua redistribuição é regida
  pela licença de propriedade do projeto; não há atribuição de banco de imagens
  externo associada ao manifesto.
- Os paths SVG embutidos para os ícones vêm do **Lucide**, sob licença **ISC**.
  A origem (`lucide-icons/lucide`) e o aviso de licença ISC devem ser
  preservados em qualquer redistribuição do componente.

Essas declarações de licença não substituem a revisão visual humana do stock:
a aprovação editorial das folhas de contato continua sendo um gate humano,
independente do QA automatizado.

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

No estado atual, somente `LAW_FIRM` é restrito. O arquivo preserva **230
active legados + 92 draft do lote A**, com **8 designs públicos** para esse
segmento; `ticket-servicos` também fica fora da oferta.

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

O Design v3 está **sempre disponível**. Não existe flag global, allowlist de
salão, estado desligado ou erro específico de rollout. As rotas usam os
middlewares existentes de autenticação, permissão, assinatura e RLS.

| Rota | Contrato |
|---|---|
| `GET /posts/designs?barbershopId=` | Segmento lido no servidor; lista designs `active` permitidos para o segmento; ETag SHA-256, `Cache-Control: private, no-cache` e suporte a `If-None-Match`/304 |
| `GET /posts/design-thumbnails/:file` | Miniatura estática pública, sem `?barbershopId=`, JPEG, ETag do hash, 304 condicional e `Cache-Control: public, max-age=31536000, immutable`; somente designs `active` |
| `POST /posts/designs/preview` | Body `.strict()` com `barbershopId`, `designKey`, `designVersion?`, `format?`, `overrides?` e `data?`; JPEG de 540 px, warnings e suggestions |
| `POST /posts` | Toda arte nova é persistida pelo Design v3; `designKey?` ausente usa a família `active` padrão do segmento; os campos legados `templateKey`, `paletteKey`, `designOptions` e `priceSplit` são **recusados com 400** |
| `PATCH /posts/:id` | Alteração visual usa o design salvo ou, em post legado, a família `active` padrão; sem alteração visual não toca nas colunas de design; os mesmos 4 campos legados são **recusados com 400** |

As rotas de design estão registradas no OpenAPI e no golden
`src/tests/contract/openapi.golden.json`. A validação Zod continua sendo a
fonte de erro 400 da aplicação; o schema Fastify documenta o mesmo contrato.

### 10.0 Rotas e código legado removidos (2026-11-28)

As cinco rotas do gerador legado saíram do registro do Fastify e respondem
**404**:

| Rota removida | Substituída por |
|---|---|
| `GET /posts/templates` | `GET /posts/designs` |
| `GET /posts/templates/:key/preview` | `POST /posts/designs/preview` |
| `GET /posts/palettes` | `GET /posts/designs` (paletas por segmento no catálogo) |
| `GET /posts/preview` | `POST /posts/designs/preview` |
| `POST /posts/generate` | `POST /posts` (materializa a arte final) |

Removidos junto, por não terem consumidor vivo: `postTemplates.ts`,
`postPalettes.ts`, `postImageService.ts`, `postSvgRenderer.ts`,
`postAiService.ts`, o job v1 do pool de render (SVG → PNG), a fonte
`OpenSans-Bold.ttf`, os 18 PNGs de `src/modules/posts/assets/` e os 18 JPGs da
raiz de `templates/assets/stocks/`. O conjunto canônico `stocks/gen/` (69
JPEG) e `stocks/_legacy/` (baseline do gate antimosaico) permanecem. As rotas
de agendamento (`schedule`, `cancel-schedule`, `GET /posts/scheduled`) são outro
domínio e **permanecem**.

A rejeição dos campos legados acontece em três camadas, todas com **400**:

1. hook `preValidation` `rejectLegacyPostFields` em `posts.routes.ts`, antes do
   AJV (para o campo não ser descartado em silêncio pelo
   `additionalProperties: false`);
2. `AppError` 400 no controller (`assertNoLegacyPostFields`), antes do Zod;
3. `z.never().optional()` nos schemas Zod de create/update, para que a
   rejeição valha também fora do HTTP.

Os campos recusados são `templateKey`, `paletteKey`, `designOptions` e
`priceSplit` — no corpo, na query e no `data` da prévia. Dados já gravados
nesses campos permanecem nas linhas antigas para leitura e rollback; a visão
Design v3 converte `items[]` em `designContent.services[]` e nunca executa um
backfill destrutivo.

Novos posts gravam `templateKey: "agenda-aberta"`, `paletteKey: "brand"` e
`designOptions: Prisma.JsonNull` (valores compatíveis), mas **não aceitam
entradas legadas do cliente**. `title`/`ctaText` são gravados exatamente como o
dono enviou (`null` quando ausentes): a leitura pública deriva o fallback
somente-leitura de `designContent.headline`/`designContent.cta` quando as
colunas estão vazias.

O contrato especial `priceSplit` não é mais aceito em create, update ou
prévia. As rotas rejeitam o campo com **400** antes que o AJV possa descartá-lo
em silêncio, tanto no topo do payload quanto dentro de `designOptions`. Dados
já gravados em `designOptions.priceSplit` permanecem nas linhas antigas para
leitura e rollback; a visão Design v3 converte `items[]` em
`designContent.services[]` e nunca executa um backfill destrutivo.

### Compatibilidade e migração de posts antigos

Não existe mais um contrato "feature desligada". O comportamento atual é:

| Situação | Comportamento |
|---|---|
| `GET /posts/designs` | 200 para qualquer salão autenticado; 304 quando o ETag não mudou |
| `GET /posts/design-thumbnails/:file` | 200 somente para arquivo de design `active`; 404 para hash desconhecido ou draft |
| `POST /posts/designs/preview` | 200 com design `active` permitido para o segmento |
| `POST /posts` | 201; a arte nova é sempre Design v3 |
| `PATCH /posts/:id` | 200; edição visual de post legado migra a arte para Design v3 |

Ao listar um post sem `designKey`, o backend devolve uma visão sintética com
uma família `active` válida do segmento do salão e `designContent` normalizado
a partir de `title`, `ctaText`, foco e `designOptions.priceSplit`. A adaptação
é somente de leitura. Quando o dono salva pelo editor novo, chave, versão e
conteúdo são persistidos pelo caminho normal do Design v3.

Uma chave legada removida, como `price-split`, **não** pode ser reenviada pelo
cliente: `templateKey`, `paletteKey`, `designOptions` e `priceSplit` são
recusados com 400 em create e em update (ver §10.0). As colunas antigas
(`templateKey`, `format`, `paletteKey`, `designOptions`) permanecem no schema
Prisma, sem migration, e a leitura as normaliza para a visão Design v3.

Durante a publicação de posts antigos, a exigência histórica de mídia do modelo
legado sobrevive sem o catálogo, via mapa mínimo `LEGACY_REQUIRED_MEDIA`:
`antes-depois` exige 2 fotos, `transformacao`, `profissional-destaque` e
`editorial-minimalista` exigem 1, e qualquer outra chave (inclusive
`price-split`) não exige mídia. O mapa se aplica apenas na publicação de posts
legados; posts novos (Design v3) seguem o catálogo vigente.

O preview SVG legado não existe mais: `GET /posts/preview` responde 404 e a
prévia do editor v3 vem de `POST /posts/designs/preview`.

A logo do salão fora da allowlist de hosts ou falha de carga **nunca derruba
o post**: o render degrada para o monograma e um `logger.warn` estruturado
registra apenas `barbershopId`, `source`, `host` e `reason` — nunca a URL
completa.

No create, `designKey` é opcional: sua ausência seleciona a família `active`
padrão do segmento. No update, `designContent`/`designOverrides` sem
`designKey` usam o design já salvo ou, em post legado, a família padrão.
`designVersion` sem `designKey` é aceito somente quando o post já tem uma
chave persistida; no create, a combinação é recusada com 400. Chave/versão são
resolvidas uma única vez e a mesma versão é usada no render e na persistência.
Editar a mesma chave preserva a versão salva (R2); trocar de chave usa a
versão mais recente da nova chave. Um update sem `designKey` revalida o design
já salvo contra segmento, status e gate atuais.

Se a identidade de design **salva** não existir mais no catálogo, a leitura
oferece uma família `active` válida do segmento e uma alteração visual cai
para essa família padrão. O fallback é restrito a essa situação: uma
`designKey` explicitamente solicitada que não existe, uma família `draft` e
uma família fora do segmento continuam sendo recusados com HTTP 400. O
conteúdo Design v3 persistido continua sendo a base; os campos legados só
preenchem lacunas.

A precedência da logo é `designContent.logoUrl` → logo do salão no servidor →
`designOverrides.logo.src` → monograma. O conteúdo do dono é persistido
separadamente do estilo.

No caminho de design, `designContent` é a fonte canônica de headline e CTA.
Quando o dono envia explicitamente os campos legados `title`/`ctaText`, eles
são normalizados para `designContent.headline`/`designContent.cta` e persistidos
com a arte. Textos legados acima do limite do bloco são truncados no limite
canônico; o título e o CTA default do modelo legado nunca são usados como
fallback, pois isso renderizaria conteúdo sintético.

### 10.1 Ambiente

A disponibilidade do Design v3 não é controlada por env. As envs relevantes
são apenas parâmetros operacionais, validados pelos schemas centrais de
`src/config/env.ts`:

| Grupo | Variáveis | Comportamento |
|---|---|---|
| Render | `POST_RENDER_WORKERS`, `POST_RENDER_TIMEOUT_MS`, `POST_RENDER_WARM` | Pool entre 1 e 16 workers, timeout entre 1.000 e 120.000 ms e warm-up `0`/`1` |
| Storage | `CLOUDINARY_*`, `GCS_BUCKET_NAME`, `GCS_PROJECT_ID`, `GCS_KEY_FILE_PATH`, `GCS_CREDENTIALS_JSON`, `GCS_PUBLIC_BASE_URL` | Credenciais opcionais; ADC/Workload Identity, arquivo ou JSON inline são aceitos |

Não há env de IA de posts: o gerador de sugestões por IA foi removido com o
restante do gerador legado. `AI_PROVIDER_ORDER`, `GEMINI_API_KEY`,
`GEMINI_MODEL`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY` e
`DEEPSEEK_API_KEY` saíram de `src/config/env.ts` e de `.env.example`.
`OPENAI_API_KEY` permanece documentada **apenas** para o spike de OCR
(`spikes/ocr-benchmark`), que lê a variável direto do `process.env`; a API e o
worker não a leem.

Os schemas nunca imprimem nem registram valores. `.env.example` espelha os
nomes aceitos e não contém credenciais reais.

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

As quatro colunas são nullable e aditivas, preservando posts legados. As
colunas históricas `templateKey`, `format`, `paletteKey` e `designOptions`
também permanecem no schema para rollback e para os dados já gravados. O
controller usa a mesma seleção de chave/versão para policy, render e
persistência. `designContent` enviado substitui o objeto inteiro; omitido no
update preserva o valor anterior. As migrations aditivas foram aplicadas com
`prisma migrate deploy` nos bancos locais de desenvolvimento (`agendai`) e de
testes (`agendai_db`); o `prisma migrate status` ficou "Database schema is up
to date!" em ambos. `prisma db push` não foi usado.

A remoção do rollout legacy **não adiciona migration**: nenhuma coluna é
removida e nenhum dado antigo é apagado. A normalização de posts legados
ocorre na leitura; a persistência em Design v3 acontece quando o dono salva
pelo editor novo. O auto-post de abertura também renderiza pelo Design v3 e
persiste `designKey`, `designVersion` e `designContent` já minimizados pela
política de publicidade.

O auto-post é **factual**: publica o horário de abertura do dia
(`Hoje abrimos às HH:MM.`) mais os **serviços ativos cadastrados** — nome e
preço reais, no máximo 8 (mesmo teto do `designContent`) e na ordem do
cadastro. Salão fechado ou sem horário no dia **não gera post**; serviço sem
preço aparece **sem preço** (nunca "R$ 0" nem "sob consulta"); sem serviços, o
post sai só com a headline, **sem bloco de serviços e sem espaço reservado**.
Não há CTA ("Vem pra cá!", "Entrar na fila"), promoção, combo, validade nem
preço padrão — o cron não inventa conteúdo comercial. Em `LAW_FIRM` (e em
qualquer segmento com `advertisingRestricted`), só os **nomes** dos serviços
entram: preço, promoção, validade e CTA são removidos antes de persistir e de
renderizar.

## 12. Catálogo gerado

Comando:

```bash
npx tsx scripts/posts/build-catalog.ts \
  --qa-report tmp/design-qa/report.json \
  --failed tmp/design-qa/failed-designs.json
```

Regras:

- o candidato tem 14 famílias × 23 segmentos = 322 identidades `key@version`;
- as 230 entradas legadas são preservadas exatamente, na ordem original e com
  `status: "active"`;
- o merge é monotônico: entrada existente nunca é removida, renomeada,
  sobrescrita ou rebaixada; identidades novas são anexadas como `draft`;
- **fail-closed:** QA ausente, parcial, obsoleto ou inválido impede qualquer
  acréscimo; o catálogo já publicado não é reescrito;
- QA técnico não substitui a aprovação visual humana: a promoção
  `draft → active` exige artefato de ativação posterior;
- drafts não são oferecidos publicamente;
- o catálogo público oferece a versão **ativa** mais recente por chave; uma
  versão draft mais recente não oculta a ativa. Versões antigas permanecem
  endereçáveis para posts que preservam a versão salva.

Artefato: `src/modules/posts/templates/_design/catalog.generated.json`.

| Métrica | Valor |
|---|---:|
| Entradas | 322 |
| Active | 230 |
| Draft | 92 |
| JSON compacto | 340.894 bytes |
| Arquivo formatado | 575.726 bytes |

### 12.1 Contagem por segmento

| Segmento | Active | Draft | Oferta pública |
|---|---:|---:|---:|
| `BARBERSHOP` | 10 | 4 | 10 |
| `HAIR_SALON` | 10 | 4 | 10 |
| `BEAUTY_STUDIO` | 10 | 4 | 10 |
| `NAIL_STUDIO` | 10 | 4 | 10 |
| `LASH_BROW_STUDIO` | 10 | 4 | 10 |
| `AESTHETICS` | 10 | 4 | 10 |
| `SPA` | 10 | 4 | 10 |
| `PETSHOP` | 10 | 4 | 10 |
| `MAKEUP_STUDIO` | 10 | 4 | 10 |
| `PHYSIOTHERAPY` | 10 | 4 | 10 |
| `NUTRITION` | 10 | 4 | 10 |
| `PSYCHOTHERAPY` | 10 | 4 | 10 |
| `VETERINARY` | 10 | 4 | 10 |
| `CAR_WASH` | 10 | 4 | 10 |
| `AUTO_REPAIR` | 10 | 4 | 10 |
| `PHOTO_STUDIO` | 10 | 4 | 10 |
| `TATTOO_PIERCING` | 10 | 4 | 10 |
| `COACHING` | 10 | 4 | 10 |
| `PRIVATE_CLASSES` | 10 | 4 | 10 |
| `TECH_SUPPORT` | 10 | 4 | 10 |
| `HOME_SERVICES` | 10 | 4 | 10 |
| `LAW_FIRM` | 10 | 4 | 8 |
| `OTHER` | 10 | 4 | 10 |

A diferença entre `LAW_FIRM` e os demais segmentos é intencional: as duas
famílias comerciais legadas continuam `active` no arquivo para versionamento,
`ticket-servicos` permanece `draft` e o gate não oferece nenhuma das três
publicamente. Após a aprovação do lote A, `LAW_FIRM` receberá 11 famílias
ativas (as 8 informativas + `grade-modular`, `spotlight-circulo` e
`ribbon-editorial`).

## 13. QA automatizado do lote A

Comandos:

```bash
npx tsx scripts/posts/qa-designs.ts
npx tsx scripts/posts/qa-designs.ts --segment=BARBERSHOP

# preflight isolado e fail-closed do conjunto de stock
npx tsx scripts/posts/build-stock-fallbacks.ts --check
```

O QA v5 renderiza os 322 designs candidatos nos 3 formatos, **repete cada um dos
966 renders completos** e também renderiza **966 variantes realistas** (4
serviços e 1 promoção). O pacote do lote A contém no máximo 8 folhas de
contato, combinando os dois perfis para permitir a revisão humana tanto da
composição cheia quanto da esparsa. Ele valida, sem revisão visual
automática:

- preflight dos 69 stocks: presença, JPEG, dimensões, bytes, SHA-256, manifesto
  v2 e gate antimosaico;
- fallback de foto efetivamente composto (MIME JPEG esperado);
- dimensões e MIME exatos;
- arte final ≤400 KiB;
- caixas dentro do canvas e sem colisão;
- texto estimado dentro da caixa;
- contraste AA nas cores resolvidas;
- ausência de texto/bloco comercial inventado;
- dados mínimos;
- gate `advertisingRestricted` (nomes/áreas reais preservados; preço,
  promoção e validade removidos);
- perfil completo **renderizado** com **8 serviços, QR e 1 promoção** nos 966
  contextos; em segmentos restritos, o gate real remove promoção, validade e
  preços antes do render;
- perfil realista **renderizado** com **4 serviços e 1 promoção** nos 966
  contextos; em segmentos restritos, o gate real remove promoção, validade e
  preços antes do render;
- story esparsas: altura da lista, fonte e ícone das linhas com 1, 2, 3 e 4
  serviços em `poster-promo`, `vale-presente` e `neon-vidro`;
- área vertical sem elemento de conteúdo dentro do teto de cada formato nos
  dois perfis; folga menor que 3 pontos percentuais gera alerta não reprovante;
- determinismo byte a byte;
- unicidade SHA-256 global;
- gate de diversidade dHash de 10 bits nos perfis completo e realista dentro
  do mesmo segmento/formato;
- comparação byte a byte dos **1.380 hashes legados** por
  `designKey + format + profile + SHA-256` contra o baseline v4 rastreável;
- capacidade de 0–8 serviços para as quatro famílias novas: zero serviço não
  reserva espaço e todas as contagens permanecem geometricamente válidas;
- foto opcional das famílias novas validada com e sem foto do dono;
- promoção, QR e publicidade restrita validados para as quatro famílias novas.

### 13.1 Dois perfis e área vazia

O QA **renderiza** dois perfis para todos os 322 designs candidatos: o perfil
**completo** usa 8 serviços, QR e uma promoção quando o segmento permite; o
perfil **realista** usa 4 serviços e uma promoção quando o segmento permite.
Em um segmento restrito, o próprio gate oficial remove promoção, validade e
preços antes do render, preservando somente nomes/áreas reais. O gate restrito
é contabilizado separadamente nos **84 renders oficiais** (14 designs
candidatos `LAW_FIRM` × 3 formatos × 2 perfis). Assim, a métrica sempre
representa uma composição publicável.

A geometria e a área vazia são medidas na arte já resolvida/renderizada. A área
vazia considera ocupada toda linha vertical que intersecta ao menos um bloco
de conteúdo do dono; a fração restante não pode ultrapassar o teto do formato.

| Formato | Referência `full` | Teto QA | Máximo `full` | Referência `realistic` | Máximo `realistic` |
|---|---:|---:|---:|---:|---:|
| `square` | 38,5% | **55%** | 46,8% | 40,9% | 51,4% |
| `portrait` | 40,6% | **60%** | 52,2% | 48,9% | 55,0% |
| `story` | 40,6% | **65%** | 60,8% | 59,0% | 59,0% |

As referências são os máximos observados nas famílias `ouro-escuro` e
`foto-cheia-cartao`; o contrato v5 exige a calibração exata de cada perfil.
Acima do teto, o design reprova. Uma folga menor que **3 pontos percentuais**
gera um item em `warnings[]`, mas não reprova o design nem o coloca em
`draft`. No QA final não houve falhas nem alertas.

Em `LAW_FIRM`, a densificação usa somente nomes/áreas reais: preço, promoção
e validade continuam removidos, e o caminho comercial não foi alterado. A
tabela abaixo preserva a comparação histórica dos 10 designs legados; o QA
v5 atual verifica também os 4 designs candidatos do segmento nos dois perfis
e nos três formatos, com o mesmo teto.

| Perfil/formato | Maior área vazia antes | Maior área vazia depois | Teto | Folga final |
|---|---:|---:|---:|---:|
| `full/square` | 51,5741% | 43,7037% | 55% | 11,2963 p.p. |
| `full/portrait` | 60,0741% | 48,4444% | 60% | 11,5556 p.p. |
| `full/story` | 67,7604% | 55,8854% | 65% | 9,1146 p.p. |
| `realistic/square` | 54,9074% | 50,1852% | 55% | 4,8148 p.p. |
| `realistic/portrait` | 58,2963% | 52,8148% | 60% | 7,1852 p.p. |
| `realistic/story` | 58,9583% | 58,9583% | 65% | 6,0417 p.p. |

Os dois designs `LAW_FIRM` que historicamente concentravam área vazia foram
verificados **design a design** na execução de 2026-11-28 05:12:49 UTC — não
só pelo máximo agregado do segmento:

| Design | Perfil/formato | Área vazia | Teto | Folga | Margem mínima exigida (2 p.p.) |
|---|---|---:|---:|---:|---|
| `law-firm-editorial` | `full/story` | 46,6667% | 65% | 18,3333 p.p. | OK |
| `law-firm-editorial` | `realistic/story` | 49,9479% | 65% | 15,0521 p.p. | OK |
| `law-firm-vale-presente` | `full/square` | 38,9815% | 55% | 16,0185 p.p. | OK |
| `law-firm-vale-presente` | `realistic/square` | 50,1852% | 55% | 4,8148 p.p. | OK |

Nenhum texto, preço ou dado foi inventado para achieves esses números: a
densificação usa somente nomes/áreas reais do serviço e a regra de remoção de
preço/promoção/validade do segmento restrito permanece intacta.

A regressão histórica de `LAW_FIRM` já havia canonicalizado as 1.380
combinações perfil/formato/design sem piora; o QA v5 atual volta a comparar
todas elas byte a byte contra o baseline v4 aceito e confirma **1.380/1.380
matches**, sem qualquer divergência. Para as três famílias esparsas legadas em
story, o QA de 4 serviços exige lista com altura ≥616 px, fonte ≥30 px e
ícone ≥34 px; testes unitários cobrem também 1, 2 e 3 serviços. Um bloco sem
dado não é renderizado e não reserva espaço.

### 13.2 Última execução automatizada registrada

| Métrica | Resultado |
|---|---:|
| Execução | 2026-11-28 05:12:49 UTC (`scope: ALL`, QA v5) |
| Renders completos esperados / realizados | 966 / 966 |
| Renders realistas esperados / realizados | 966 / 966 |
| Total de renders | **1.932** |
| Falhas / alertas | **0 / 0** |
| SHA-256 únicos completos / realistas | **966 / 966** / **966 / 966** |
| Hashes legados comparados / preservados | **1.380 / 1.380** |
| dHash únicos globais completos / realistas | 710 / 749 |
| Distância dHash mínima no mesmo segmento/formato — completa / realista | **11 bits** / **11 bits** (gate: 10 bits) |
| Limite mínimo configurado | **10 bits** nos dois perfis |
| Stock SHA-256 / dHash globais únicos | **69 / 69** / 59 / 69 (9 grupos duplicados, informativos) |
| Mosaico dos stocks — média / máximo | 11,83% / **19,21%** (gate de 25%) |
| Área vazia máxima `full` — square / portrait / story | 46,8% / 52,2% / 60,8% (tetos de 55% / 60% / 65%) |
| Área vazia máxima `realistic` — square / portrait / story | 51,4% / 55,0% / 59,0% (tetos de 55% / 60% / 65%) |
| Maior arte completa / realista | 233.920 / 236.183 bytes (≤ 400 KiB) |
| Volume total completo / realista | 98.567.597 / 90.461.410 bytes |
| Renders com gate `advertisingRestricted` | 84 (14 designs `LAW_FIRM` × 3 × 2 perfis) |
| Duração | 711.254 ms |

Esses números são o registro de uma execução automatizada; não constituem
aprovação visual/editorial. O pacote procedural-v2 foi importado byte a byte,
validado e mantido em `stocks/gen/`; a aprovação humana das folhas de contato
continua obrigatória. Nenhuma imagem, miniatura, render ou folha de contato
foi aberta visualmente na execução do QA v5.

Há 116 grupos globais de colisão dHash no perfil completo. Eles são
informativos pela regra adotada: o gate de diversidade é aplicado entre
alternativas no mesmo segmento/formato nos dois perfis; colisões entre
segmentos ou formatos diferentes não reprovam o lote. Saída SHA-256 byte a
byte idêntica entre designs continua sendo falha. Nenhuma saída byte a byte
idêntica permanece.

O relatório v5 completo é a **única** entrada aceita pelo gerador de catálogo
para anexar famílias novas. Sem `--qa-report`/`--failed` válidos, ou com
relatório parcial/versão antiga, inventário/fingerprint divergente, 966
renders completos + 966 realistas ausentes, baseline legado divergente,
gate diferente de 10 bits, SHA duplicado, arte acima de 400 KiB, mosaico fora
da calibração, referências/área vazia fora da calibração dos dois perfis ou
`warnings[]` estruturalmente inválido, **nenhuma escrita** é feita no
catálogo publicado (fail-closed). O merge também nunca rebaixa uma entrada
existente; QA técnico não promove `draft → active`, pois a ativação depende
da aprovação visual humana.

Artefatos:

- `tmp/design-qa/report.json`;
- `tmp/design-qa/failed-designs.json` (vazio na execução final);
- `tmp/review-pack-A/*.jpg` (8 folhas do lote A);
- `tmp/review-pack-A/index.json`.

As 8 folhas são geradas e validadas por metadados/hash; a aprovação editorial
humana continua pendente. A automação não abre visualmente nenhuma imagem.

## 14. Miniaturas estáticas

Comando:

```bash
npx tsx scripts/posts/build-thumbnails.ts
```

Cada design recebe uma fixture editorial determinística (nunca dados de
cliente) no formato `portrait`:

| Métrica | Valor |
|---|---:|
| Miniaturas | 322 |
| Chaves de design únicas | 322 |
| Arquivos únicos | 322 |
| Dimensões | 320 × 400 px |
| Formato | JPEG |
| Total dos arquivos | 4.617.851 bytes |
| Manifesto acumulado | 111.166 bytes |

A geração é append-only: as 230 entradas e os 230 arquivos legados são
preservados byte a byte; somente as 92 identidades novas são renderizadas e
anexadas. O SHA-256 de cada arquivo faz parte do nome (`<sha256>.jpg`), e o
manifesto mapeia `designKey`, versão e segmento para arquivo, tamanho e
dimensões. O serviço aceita somente hashes conhecidos do manifesto, resolve
entradas por `designKey + version` e as serve com política imutável de cache e
304 condicional.

A URL emitida pelo catálogo é pública e não contém `?barbershopId=`: a
miniatura é a mesma para todos os salões. A proteção editorial continua no
controller, que recusa com 404 qualquer miniatura cujo design não esteja
`active`. Assim, os 92 drafts permanecem ocultos mesmo que o hash do arquivo
seja conhecido.

## 15. Testes e validações

| Arquivo | Cobertura principal |
|---|---|
| `_design/spec.spec.ts` | Schema da promoção, catálogo de 322 entradas, chaves, uma família por segmento, R1 e drafts |
| `_design/resolve.spec.ts` | 3 formatos, regra de ouro, sparse, contraste, truncamento/fit, nudge, determinismo, foto, QR e gate que preserva nomes sem preço/promo/validade |
| `_design/layouts/phase2/sparse-story.spec.ts` | Story de `poster-promo`, `vale-presente` e `neon-vidro`: 1–4 serviços ampliam fonte/ícone e bloco ausente não reserva espaço |
| `_design/layouts/phase2/law-firm-density.spec.ts` | `LAW_FIRM` nominal: nomes/áreas preservados, conteúdo comercial removido, densidade por formato e bloco de serviços ausente |
| `_design/contentPolicy.spec.ts` | Minimização `LAW_FIRM`: promo/validade removidos, serviços só nome/ícone, parse fail-closed |
| `_design/contrast.spec.ts` | Escala de scrim (teto 0,8), focal vertical/horizontal, mapeamento zona↔recorte e null sem foto |
| `_design/renderDesign.e2e.spec.ts` | 3 famílias × BARBERSHOP × 3 formatos, dimensões, bytes, MIME, hashes, cache key e preview 540; pipeline oficial de `LAW_FIRM` remove preço/promoção/validade e preserva o nome da área |
| `controllers/PostsController.spec.ts` | Compatibilidade de posts antigos: listagem normalizada, rejeição 400 dos 4 campos legados em create/update, publicação com a exigência histórica de mídia do modelo legado, agendamento de post antigo `price-split` sem rerenderizar, ações e deleção |
| `controllers/postsDesignV3.spec.ts` | Disponibilidade permanente, catálogo/ETag, R1, preview, create/update, `designContent`, normalização de post legado, fallback apenas para design salvo ausente, minimização em update, chave/versão, gate e thumbnail público/immutable/304 |
| `services/legacyPostAdapter.spec.ts` | Mapeamento read-only de campos legados, precedência do conteúdo Design v3, truncamento, publicidade restrita, degradação sem segmento e fallback de leitura para identidade salva ausente |
| `shared/infra/http/routes/postsDesignV3.routes.spec.ts` | Rotas reais: catálogo público de `LAW_FIRM` omite `law-firm-poster-promo` e `law-firm-vale-presente`; os 5 kinds de promoção em prévia (200 + campo no renderer), criação (201 + `designContent` persistido) e atualização (200 + persistido); cada kind inválido → 400 sem renderer/persistência; entrada `priceSplit` removida → 400 sem persistência; `background` por variante válido → 200 e malformado → 400; a prévia entrega o conteúdo comercial original com `advertisingRestricted=true`; as 5 rotas legadas → 404 |
| `services/designThumbnails.spec.ts` | 322 entradas, existência, dimensões, bytes e SHA-256 das miniaturas |
| `_engine/image.spec.ts` | Carga/processamento do fallback local em `stocks/gen`, allowlist/Cloudinary e bloqueio HTTP/loopback/data-URI; stock fora do registro canônico é recusado |
| `_engine/stocks.spec.ts` | 69 chaves/variantes físicas, manifesto, JPEG 1080 × 1350 e hashes únicos; allowlist canônica do motor |
| `shared/services/secureImageLoader.spec.ts` | SSRF: IPv4/IPv6 privados, metadata, redirect, 5 MB, magic bytes, deadline de body/decode |
| `services/postBroadcastService.spec.ts` | Broadcast sem `fetch` global: só `loadSecureExternalImage` e URL `https:` |
| `scripts/posts/qa-policy.spec.ts` | QA confiável só com 966 renders completos + 966 realistas, versão 5, inventário/fingerprints exatos, baseline legado de 1.380 hashes, gate dHash 10 bits nos dois perfis, SHA único, arte ≤400 KiB, mosaico e referências/área vazia calibrados, `warnings[]` estruturados (fail-closed) |
| `scripts/posts/qa-metrics.spec.ts` | Métrica pura de linhas sem conteúdo e fronteira warning/reprovação de 3 pontos percentuais |
| `scripts/posts/qa-law-firm.spec.ts` | Gate geométrico dos 10 designs `LAW_FIRM` × 2 perfis × 3 formatos, sem renderização |
| `scripts/posts/stock-assets.spec.ts` | Contrato exato dos 69 stock, JPEG/dimensões/bytes/SHA, manifesto `procedural-v2`, mosaico calibrado (novo passa; 69 legados falham) e fail-closed |

Validação automatizada registrada em 2026-11-27, sobre o estado final sem
commit da remoção do rollout legacy:

```text
NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck    OK
NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck:design
                                                               OK
npx vitest run --maxWorkers=1 src/modules/posts/controllers/PostsController.spec.ts src/modules/posts/controllers/postsDesignV3.spec.ts src/modules/posts/services/legacyPostAdapter.spec.ts src/shared/infra/http/routes/postsDesignV3.routes.spec.ts
                                                               OK (4 arquivos / 119 testes)
npm run test:unit                                          OK (397 arquivos / 3.938 testes)
npm run test:integration                                   OK (33 arquivos; 282 testes aprovados / 1 ignorado)
npm run contract:openapi:update -- --hookTimeout=900000    OK (1 teste; golden revisado)
npx tsx scripts/posts/build-stock-fallbacks.ts --check      OK (69/69; mosaico máx 19,21%)
npx tsx scripts/posts/qa-designs.ts                         OK (QA v5; 966/966 completos + 966/966 realistas; 0 falhas; 0 alertas; 710 dHash únicos; Hamming mín 11/11; maior arte 236.183 B)
npx tsx scripts/posts/verify-thumbnails.ts                  OK (322/322; 0 ausentes; 0 hashes divergentes; 0 órfãos)
npx vitest run --maxWorkers=1 src/modules/posts/services/designThumbnailIntegrity.spec.ts
                                                               OK (2 testes)
npm run build                                              OK
npm run architecture:check                                 OK (1.646 módulos / 5.274 dependências; 113 avisos / 0 erros)
npm run docs:check                                         OK
npm run audit:portuguese -- --md                           OK (13.840 ocorrências; 1.616 arquivos)
git diff --check                                           OK
git diff --cached --check                                  OK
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
   `scripts/posts/verify-thumbnails.ts` (322 designs, 0 ausentes, 0 hashes
   divergentes, 0 órfãos; prefixo das 230 miniaturas legadas preservado).
1d. ~~**Contrato de feature desligada:**~~ encerrado no backend em 2026-11-27:
   o Design v3 ficou sempre disponível e os gates/allowlists foram removidos.
   O frontend ainda conserva o fallback de rede/404 por compatibilidade, mas
   não existe mais um estado de rollout no servidor.
1e. ~~**Log estruturado de logo bloqueada:**~~ entregue: `loadExternalImageUrl`
   e `materializeLogoSource` registram `barbershopId`/`source`/`host`/`reason`
   sem expor a URL; logo fora da allowlist degrada para o monograma sem falhar
   o post.
2. **Editor nível 2:** arrastar/redimensionar de verdade; hoje a persistência
   oferece `nudge` e escala por elemento.
3. **Revisão visual humana:** as 8 folhas de contato do lote A foram geradas
   no QA v5 e validadas apenas por dimensões, bytes, SHA-256 e fingerprint do
   renderer, sem abertura visual durante esta execução. É necessária a
   aprovação visual/editorial humana de todas as folhas antes de qualquer
   promoção `draft → active` das 92 famílias novas.
4. **Ativação operacional:** o Design v3 já está sempre disponível no backend;
   resta apenas monitorar catálogo, cache, latência e erros de render nos
   ambientes existentes. Nenhuma flag deve ser reintroduzida para controlar a
   disponibilidade.
5. ~~**Importação do stock curado:**~~ entregue: os 69 arquivos do pacote
   procedural-v2 foram copiados byte a byte, os 69 legados foram preservados
   em `stocks/_legacy/`, o manifesto v2 e o gate antimosaico foram validados.
   Falta somente a aprovação visual/editorial humana antes de promover
   qualquer família `draft`.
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
