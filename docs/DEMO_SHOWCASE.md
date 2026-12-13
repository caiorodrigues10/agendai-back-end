# Showcase de demonstração (16 negócios)

Seed local de demonstração com **16 negócios**, agenda viva, histórico,
financeiro, CRM, estoque, avaliações e imagens reais selecionadas pelo
manifesto `../agendaja-materiais/manifest.json`.

Todos os tenants e registros de fixture usam UUIDs determinísticos. A
**identidade da fase de mídia é o NOME normalizado do arquivo** (`fileKey`,
NFC): o UUID de `PostMedia` e do post de galeria deriva dele, nunca da posição
na pasta. No mesmo
dia, uma nova execução preserva as contagens e os estados terminais; o modo
`--refresh` reancora somente a agenda corrente/futura.

- CLI: `scripts/seed-demo-showcase.ts`
- Implementação: `src/shared/utils/demoShowcaseSeed.ts`,
  `demoShowcaseDensity.ts`, `demoShowcaseFinancial.ts`,
  `demoShowcaseHelpers.ts`, `demoShowcaseAssets.ts` e `demoShowcaseMedia.ts`
- Manifesto: `../agendaja-materiais/manifest.json`
- Fotos de produto/publicações: `../postsbusinesscategories` (`--images=<dir>`; alias legado: `--media=<dir>`)

## Pré-requisitos e guardas

```bash
cd backend

# Seed e verificação exigem a trava explícita de ambiente local.
export SEED_DEMO=true

# Senha usada para todos os usuários demo. Nunca gravá-la em arquivo.
export SEED_DEMO_SHOWCASE_PASSWORD='<senha-local-forte>'
```

- O seed é recusado fora de desenvolvimento/local e não deve ser usado em
  produção.
- A senha vale para dono e equipe. Ela fica somente no ambiente do processo.
- `--list` é estático: não exige `SEED_DEMO`, senha ou conexão com o banco.
- `--refresh` e as trocas de imagem não exigem senha; o refresh também não
  processa nem reenvia imagens.

## Comandos principais

```bash
# Seed completo dos 16 negócios.
SEED_DEMO=true SEED_DEMO_SHOWCASE_PASSWORD='<senha>' \
  npm run prisma:seed:demo-showcase

# Reancora a agenda na data atual sem purge e sem upload.
SEED_DEMO=true npm run prisma:seed:demo-showcase -- --refresh

# Verificação real: banco, login owner, seis telas privadas e HEAD das imagens.
# A API de dev precisa estar no ar.
SEED_DEMO=true SEED_DEMO_SHOWCASE_PASSWORD='<senha>' \
  npm run prisma:seed:demo-showcase -- --verify \
  --api=http://127.0.0.1:3333/api

# Lista ids, nomes e e-mails sem tocar no banco.
npm run prisma:seed:demo-showcase -- --list

# Processa somente um id do manifest ou um segmento.
SEED_DEMO=true SEED_DEMO_SHOWCASE_PASSWORD='<senha>' \
  npm run prisma:seed:demo-showcase -- --only=barbearia
SEED_DEMO=true SEED_DEMO_SHOWCASE_PASSWORD='<senha>' \
  npm run prisma:seed:demo-showcase -- --only=LAW_FIRM
```

Opcionais: `--materials=<dir>`, `--examples=<dir>`, `--images=<dir>`,
`--media=<dir>` (alias), `--output=<dir>` e `--api=<baseUrl incluindo /api>`.

`--examples=<dir>` aponta as pastas das **imagens de referência** (padrão:
`<monorepo>/exemplos`); `--materials` aponta os materiais de logo/capa;
`--images=<dir>` aponta a pasta de **fotos de produto e publicações** (padrão:
`<monorepo>/postsbusinesscategories` — ver próxima seção).

> **Nome da flag:** a pasta de mídia usa `--images=<dir>`. O alias
> `--media=<dir>` continua aceito para compatibilidade. A troca de logo/capa
> usa `--replace-images=<id>` e permanece separada.

### Login da API durante a verificação

O `--verify` autentica cada owner por `POST /api/auth/login`, usa o token
`accessToken` como Bearer e chama endpoints privados reais. Em desenvolvimento,
o limite padrão de login é 10/min por IP; para verificar 16 tenants em uma
execução, inicie a API com `LOGIN_RATE_LIMIT_MAX=100` ou maior. Essa variável é
ignorada em produção.

A rota pública `GET /barbershops/:id/offers` tem rate limit próprio fixo em
10/min por IP (não configurável por env): o `--verify` espaça automaticamente
as chamadas de ofertas em 7s (no máximo 9 por janela) para varrer os 16
negócios sem receber 429.

## Roteiro de apresentação em 5 minutos

1. **0:00–0:45 — Agenda:** abrir o negócio e mostrar a agenda viva. No dia
   corrente há atendimentos da manhã concluídos, um em andamento e uma
   confirmação nas próximas 4–6 horas; a tarde fica livre. O próximo dia
   aberto aparece cheio.
2. **0:45–1:30 — Clientes/CRM:** mostrar clientes, histórico, contatos de
   reativação e indicadores calculados a partir de atendimentos concluídos.
3. **1:30–2:30 — Financeiro:** mostrar caixa, ledger, comissões, despesas,
   Fiado e fechamento diário.
4. **2:30–3:30 — Estoque e vendas:** mostrar catálogo, saldos, movimentos e
   vendas nos segmentos que possuem produtos.
5. **3:30–4:30 — Metas:** mostrar as metas de APPOINTMENTS e REVENUE e o
   progresso calculado.
6. **4:30–5:00 — Presentação:** mostrar logo, capa, plano Pro e a página
   pública com tráfego de 30 dias.

Roteiros recomendados:

- Barbearia e PetShop: Agenda → Caixa → Estoque → Vendas.
- Demais 14 negócios: Agenda → CRM → Caixa → Metas.
- Advocacia: Agenda → CRM → Caixa → Metas; estoque e vendas são N/A por
  restrição do segmento.

## Logins

| negócio | nome exibido | owner | equipe |
|---|---|---|---|
| `barbearia` | Barbearia Navalha de Ouro | demo+owner.barbearia@agendai.local | demo+staff.barbearia.0@agendai.local, demo+staff.barbearia.1@agendai.local |
| `cilios` | Estúdio Cílios Aurora | demo+owner.cilios@agendai.local | demo+staff.cilios.0@agendai.local, demo+staff.cilios.1@agendai.local |
| `manicure` | Ateliê Unhas de Cereja | demo+owner.manicure@agendai.local | demo+staff.manicure.0@agendai.local, demo+staff.manicure.1@agendai.local |
| `maquiagem` | Paetê Makeup Studio | demo+owner.maquiagem@agendai.local | demo+staff.maquiagem.0@agendai.local, demo+staff.maquiagem.1@agendai.local |
| `spa` | Spa Sereno | demo+owner.spa@agendai.local | demo+staff.spa.0@agendai.local, demo+staff.spa.1@agendai.local |
| `petshop` | Patinhas Banho e Tosa | demo+owner.petshop@agendai.local | demo+staff.petshop.0@agendai.local, demo+staff.petshop.1@agendai.local |
| `fisioterapia` | Movimento Fisioterapia | demo+owner.fisioterapia@agendai.local | demo+staff.fisioterapia.0@agendai.local, demo+staff.fisioterapia.1@agendai.local |
| `nutricao` | Nutrição Vital | demo+owner.nutricao@agendai.local | demo+staff.nutricao.0@agendai.local, demo+staff.nutricao.1@agendai.local |
| `psicologia` | Psicologia Horizonte | demo+owner.psicologia@agendai.local | demo+staff.psicologia.0@agendai.local, demo+staff.psicologia.1@agendai.local |
| `lavajato` | Brilho Lava Jato | demo+owner.lavajato@agendai.local | demo+staff.lavajato.0@agendai.local, demo+staff.lavajato.1@agendai.local |
| `mecanica` | Auto Center Aurora | demo+owner.mecanica@agendai.local | demo+staff.mecanica.0@agendai.local, demo+staff.mecanica.1@agendai.local |
| `fotografia` | Lume Fotografia | demo+owner.fotografia@agendai.local | demo+staff.fotografia.0@agendai.local, demo+staff.fotografia.1@agendai.local |
| `tatuagem` | Tinta & Arte Studio | demo+owner.tatuagem@agendai.local | demo+staff.tatuagem.0@agendai.local, demo+staff.tatuagem.1@agendai.local |
| `diarista` | Casa Organizada | demo+owner.diarista@agendai.local | demo+staff.diarista.0@agendai.local, demo+staff.diarista.1@agendai.local |
| `domiciliar` | Mãos Que Ajudam | demo+owner.domiciliar@agendai.local | demo+staff.domiciliar.0@agendai.local, demo+staff.domiciliar.1@agendai.local |
| `advocacia` | Advocacia Horizonte | demo+owner.advocacia@agendai.local | demo+staff.advocacia.0@agendai.local, demo+staff.advocacia.1@agendai.local |

A senha de todos é `SEED_DEMO_SHOWCASE_PASSWORD`.

## O que é populado

Por negócio:

- exatamente **1 owner e 2 funcionários**, com nomes, contatos, agenda,
  endereço/cidade, coordenadas, telefone e plano Pro com assinatura ativa;
- **6–8 serviços** com comissão e **29–34 clientes**, com CPF sintético válido,
  telefone normalizado e consentimento de marketing;
- agenda histórica e futura com aproximadamente **360–414 atendimentos**, sem
  sobreposição de profissional e somente dentro dos dias/horários abertos;
- ledger de caixa, comissões, despesas, metas, pacotes, fidelidade e vouchers;
- CRM financeiro e agregados de reativação derivados de atendimentos
  concluídos; fila nos segmentos compatíveis;
- avaliações e 12 convites de reputação nos segmentos sem publicidade
  restrita; `LAW_FIRM` fica com zero avaliações e zero convites;
- **imagens de referência** (fase opcional) anexadas (`ATTACHED`) nos 7
  negócios com pasta em `exemplos/`: uma âncora em atendimento concluído
  recente **+** ~30–40% dos agendamentos futuros (`CONFIRMED`/`CHECKED_IN`) da
  janela hoje+3 dias, com 1..3 referências cada — **1 asset por linha**
  (`public_id` derivado do id da linha); no refresh as linhas são reancoradas
  no banco e os assets privados são reutilizados (sem reenvio);
- um atendimento histórico concluído marcado como **fiado** em cada negócio,
  sem converter pagamentos em dinheiro;
- catálogo, estoque, RetailSale e RetailSaleLine nos segmentos em que produto
  e venda são coerentes; os demais mantêm Fiado de serviço;
- **fotos de produto** (`Product.imageUrl`) e **fotos de publicações**
  (`PostMedia.inGallery` + 2–4 `feedPost` `PUBLISHED`) nos 11 negócios com
  pasta em `postsbusinesscategories/` — ver a fase de mídia abaixo;
- `Payment` fictício `approved`, sem `providerPaymentId` e sem chamada real a
  provedor;
- `DailyCloseout` do último dia aberto;
- tráfego da página pública em 30 dias e dados específicos de pets, veículos,
  casos jurídicos e serviços domiciliares.

### Agenda viva

A agenda usa o relógio civil de São Paulo. O dia corrente começa com a manhã
concluída, passa por um atendimento `CHECKED_IN` e uma confirmação 4–6 horas
à frente; a tarde permanece livre. O próximo dia aberto recebe a agenda cheia.
Se o dia corrente estiver fechado ou já não tiver janela útil, o par de dias
muda para os próximos dias abertos.

O mês anterior recebe volume menor que o mês corrente para que a comparação
de receita continue crescendo mesmo nos primeiros dias do mês.

## Refresh

```bash
SEED_DEMO=true npm run prisma:seed:demo-showcase -- --refresh
```

O refresh:

- reancora somente a agenda corrente/futura;
- não faz purge e não reenvia logo/capa;
- **reancora as imagens de referência no banco** (as linhas dos agendamentos
  futuros são recriadas pelo CASCADE + fase de referências) — quando os ids das
  linhas se repetem, o storage **não recebe bytes novos**: o asset **da própria
  linha** é reutilizado pela pré-checagem `getPrivateObjectInfo` do adaptador
  do showcase (contador `reused`), sem reenvio. Se a janela futura mudar e
  produzir ids de linha novos, esses ids recebem seus próprios assets (um
  upload por linha nova). Depois que **todas** as linhas novas de **todos** os
  negócios selecionados estão `ATTACHED`, a **confirmação global** lista no
  Cloudinary o namespace exclusivo da fixture (`…/d1a0b030-`) e apaga os
  assets que ficaram **sem nenhuma linha viva** (contador `obsoleteRemoved`) —
  é o que reconcilia os `public_id`s que um refresh deixou para trás quando a
  janela mudou de id;
- preserva clientes, serviços, agendamentos históricos, ledger, eventos CRM,
  pagamentos, reviews, comissões, fidelidade, uso de vouchers, Fiado e estoque
  terminal;
- não converte pagamentos nem reescreve estados terminais: um agendamento
  `CANCELLED` (e a imagem de referência removida dele na hora do cancelamento)
  **permanece assim** em qualquer reexecução. A linha apagada não é
  ressuscitada e o seed não “desfaz” o cancelamento;
- aceita `--only=<id>` para reancorar um recorte.

A validação local compara as linhas SQL antes/depois, inclusive `updatedAt`.
Clientes, serviços, histórico, dados financeiros, CRM, estoque e URLs de
imagem permanecem idênticos.

## Trocar imagens de um negócio

O manifesto é a fonte de verdade dos filenames. As trocas abaixo processam e
reenviam **somente o tenant escolhido**.

### Inverter logo e capa

```bash
SEED_DEMO=true npm run prisma:seed:demo-showcase -- --swap-images=barbearia
```

O comando inverte `logo` e `banner` no manifest, processa os dois assets e
reenvia apenas aquele negócio. Execute o mesmo comando novamente para
restaurar a ordem original.

### Usar arquivos específicos

```bash
SEED_DEMO=true npm run prisma:seed:demo-showcase -- \
  --replace-images=barbearia \
  --logo=/caminho/para/logo.png \
  --banner=/caminho/para/banner.png
```

- `--logo` e `--banner` aceitam caminhos absolutos; apenas o basename é
  copiado para a pasta do negócio.
- O manifest passa a referenciar os arquivos instalados.
- O `publicId` físico do tenant é mantido; a URL recebe uma query de versão
  para invalidar cache.
- Em caso de falha, o manifest e os arquivos substituídos são restaurados.
- A troca não pode ser combinada com `--only`, `--verify`, `--purge` ou
  `--refresh`.

## Fotos de produto e publicações (fase de mídia)

O seed também preenche, a partir da pasta `postsbusinesscategories/`
(`--images=<dir>`; alias `--media=<dir>`; **padrão**:
`<monorepo>/postsbusinesscategories`):

```
<dir>/products/<pasta>/*.png   → foto de `Product.imageUrl` (painel Produtos + carrossel público)
<dir>/posts/<pasta>/*.png      → fotos da galeria (`PostMedia.inGallery`) + posts publicados
```

```bash
# Padrão: localiza `postsbusinesscategories` pelo nome (como `exemplos`).
SEED_DEMO=true SEED_DEMO_SHOWCASE_PASSWORD='<senha>' \
  npm run prisma:seed:demo-showcase

# Aponta outra pasta (válida no seed e no --verify).
SEED_DEMO=true SEED_DEMO_SHOWCASE_PASSWORD='<senha>' \
  npm run prisma:seed:demo-showcase -- --images=/caminho/para/postsbusinesscategories
```

- **Pasta ausente = fase pulada** (aviso no log, o seed não falha). O mesmo
  vale para `--verify`: as checagens de foto/galeria ficam de fora com aviso.
- **Mapa pasta → segmento**: um único objeto tipado
  (`DEMO_MEDIA_FOLDER_SEGMENTS` em `demoShowcaseMedia.ts`), com as chaves
  normalizadas (trim/NFC/minúsculas/sem acento) — ` barber` (espaço à
  esquerda) e `jet wash` caem sozinhos. Pasta desconhecida ou segmento sem
  negócio no manifesto é **erro do plano**, nunca um chute.
- **Foto de produto ↔ produto**: pareamento por similaridade de tokens
  (bigramas + contenção), com atribuição **global ótima** (cada arquivo em um
  produto distinto). Score baixo (`< 0,35`) ou pareamento dentro da folga de
  ambiguidade (`0,04`) é **erro explícito** com o relatório
  `pasta → arquivo → produto (score)`; **produto sem imagem é erro** e arquivo
  sem produto correspondente é aviso (o plano não falha por sobra de arquivo).
- **Foto → serviço/preço**: regra explícita — o nome do serviço aparece no
  arquivo como palavra inteira OU algum token do serviço (≥4 letras) casa com
  Dice ≥ 0,7. Com match, `title` = nome do serviço real do negócio e
  `priceCents` = preço × 100; sem match, os dois ficam `null`.
- **Processamento**: `sharp` → WebP (produto: lado maior ≤ 1200 px, qualidade
  82; galeria: largura ≤ 2000 px, qualidade 80), sempre ≤
  `POST_MEDIA_MAX_BYTES`. Cópias processadas em `tmp/demo-showcase-images/`
  (fora do Git). Nada é aberto em ferramenta de visualização.
- **Upload pelo storage da aplicação** (`IStorageProvider`/Cloudinary; storage
  local de dev só sem credenciais), pastas `demo-showcase/products` e
  `demo-showcase/media`, `public_id` determinístico derivado da UUID fixture
  (`demo-showcase/products/<productId>`, `demo-showcase/media/<postMediaId>`).
- **Idempotência e identidade**: UUIDs no namespace fixture `d1a0b031-`
  derivados do **`fileKey` (nome NFC do arquivo)** —
  `demoMediaPostMediaUuid(businessId, fileKey)` e
  `demoMediaGalleryPostUuid(businessId, fileKey)` (post de galeria usa o
  `fileKey` da foto primária); `postPhotoIndexes` serve só para ordenar e
  escalonar datas, nunca para gerar ID. O `public_id` continua derivado da
  UUID (par exato UUID + `public_id`). A URL só é gravada
  **depois** do upload; numa reexecução o asset/página existente é reutilizado
  **sem reenviar bytes** (contadores `upload(s) novo(s)` = 0).
- **Galeria**: até `GALLERY_MAX_PHOTOS` (30) fotos por negócio **contando as
  de terceiros** (`inGallery = true` de uploads pela API), ordem estável por
  nome de arquivo (identidade = nome normalizado, NFC), `createdAt`
  escalonado (1 foto a cada 1–2 dias para trás) e `createdAt` **não** é
  reescrito numa reexecução.
- **Posts**: `min(4, fotos)` `feedPost` `PUBLISHED` por negócio — 2 a 4 posts
  quando há fotos suficientes; **menos de 2 fotos na pasta é erro do plano**
  (`primaryMediaId` reaproveitado para o front deduplicar), copy curta em
  PT-BR, `publishedAt` decrescente. O post de capa existente é mantido.
- **STALE**: linha fixture (`d1a0b031-` / `d1a0b00b-`) sem destino no plano
  atual aborta o seed apontando `--purge --confirm` — nada é apagado
  automaticamente. Como a identidade é o `fileKey`, **renomear, adicionar ou
  remover uma foto deixa a linha antiga (ou a nova) sem correspondência**: a
  única correção é o `--purge` da linha stale seguido do seed — as demais
  fotos mantêm UUID e asset (nenhum reenvio).
- **`--verify` (mídia)**: refaz o inventário e o plano (arquivo sem destino é
  falha), confere a **identidade por `fileKey` nos dois sentidos** (linha
  fixture sem foto no plano e foto planejada sem linha), checa pares UUID +
  `public_id`, owner/MIME/size/`createdAt`,
  `primaryMediaId` e capa dos posts, `publishedAt`, HEAD de cada asset e o
  limite da galeria incluindo terceiros.
- **`--refresh`**: a fase roda também no refresh, mas só envia o que falta
  (ex.: produto com `imageUrl` nulo) — nada de reenvio nem mudança de estoque
  nem dos serviços já persistidos.
- **Exige `POSTS_ENABLED=true`** (backend) e `VITE_POSTS_ENABLED=true` (front)
  para a galeria aparecer no perfil público; sem isso `GET /salons/:id/gallery`
  devolve lista vazia e o `--verify` aponta a flag.

### Limites do material atual

11 pastas de posts e 9 de produtos cobrem 11 dos 16 negócios (barber, eyelash,
`jet wash`, makeup, mechanics, nails, petshop, photographer, physiotherapist,
spa, tattoo). Segmentos **sem** pasta continuam exatamente como estavam (sem
produtos inventados): o plano só roda onde há arquivo.

## Imagens de referência (fase opcional)

Além da logo/capa, o showcase pode anexar **imagens de referência** (as fotos
de `exemplos/`) aos agendamentos dos negócios que têm pasta de exemplo — é o
mesmo recurso que o cliente usa no agendamento
(`appointment_reference_images`).

```bash
# Pastas de exemplo por padrão: <monorepo>/exemplos (ou --examples=<dir>)
SEED_DEMO=true SEED_DEMO_SHOWCASE_PASSWORD='<senha>' \
  npm run prisma:seed:demo-showcase

# Aponta outra pasta de exemplos
SEED_DEMO=true SEED_DEMO_SHOWCASE_PASSWORD='<senha>' \
  npm run prisma:seed:demo-showcase -- --examples=/caminho/para/exemplos

# O refresh também reanora as referências (só no banco — o asset é reusado)
SEED_DEMO=true npm run prisma:seed:demo-showcase -- --refresh
```

Regras (as mesmas do produto, com o pipeline de demonstração simplificado):

| Regra | Como é cumprida |
|---|---|
| **Nenhuma imagem é lida/decodificada** | o arquivo é lido como **bytes opacos** (`fs.readFile`) e enviado cru — nada de `sharp`, OCR ou medição local |
| **Upload opaco direto** | mesmo port privado do produto (`IPrivateImageStorage.uploadPrivateBuffer`, `type: authenticated`); o asset nasce privado no Cloudinary |
| **Linha `ATTACHED`** | a linha nasce ligada a um atendimento do próprio tenant — **concluído** (âncora) ou **futuro** (`CONFIRMED`/`CHECKED_IN`) — já que o produto só exibe referência por agendamento |
| **`width`/`height` opcionais** | saem do **Cloudinary** (resposta do upload ou metadado do asset já existente, via adaptador exclusivo do showcase); quando não há metadado, a linha fica `0` (o backend nunca mede a imagem) |
| **Idempotência pelo banco** | id de linha determinístico (prefixo `d1a0b030-`) e checagem da linha **antes** de ler ou enviar qualquer arquivo — numa reexecução nada é lido nem reenviado |
| **1 asset por linha** | o `public_id` deriva do **id da linha** (`referenceImageFixturePublicId(shopId, rowId)`): cada linha tem seu próprio asset privado — cancelar um agendamento apaga **só** o asset dele (caminho real do produto), nunca o de outras linhas |
| **Linha viva não é ressuscitada** | a checagem ignora `deletedAt`: linha apagada não é recriada nem reativada (contada como `deletedSkipped`); linha legada viva é **migrada** para o asset da própria linha (`update` do `publicId`) |
| **`--refresh` reanora no banco** | o refresh apaga os agendamentos futuros (CASCADE apaga as linhas) e a fase recria as linhas; **quando os ids se repetem**, a pré-checagem `getPrivateObjectInfo` reutiliza o asset já existente (contador `reused`) e o `overwrite: false` do provedor nunca substitui conteúdo (um "already exists" também é tratado como sucesso) |

Detalhes:

- **8 imagens em 7 negócios** — barbearia, cílios, manicure, maquiagem,
  petshop, tatuagem (2: tatuagem e piercing) e fotografia. A lista vem do
  catálogo `DEMO_REFERENCE_IMAGE_CATALOG` (uma entrada por **arquivo real** de
  `exemplos/`); a elegibilidade vem da **política de segmento**
  (`REFERENCE_IMAGES_SEGMENT_POLICY`) — nada de `if (segmento …)`.
  Cada **linha** recebe o asset do **arquivo do plano**, mas com `public_id`
  próprio derivado do id da linha: mesmo visual, storage sem compartilhamento
  de asset entre linhas;
- **migração de linhas legadas**: linhas `ATTACHED` vivas que ainda apontam
  para um `public_id` de plano antigo são migradas para o asset da própria
  linha (upload + `update` do `publicId`). A remoção dos legados é uma **segunda
  fase global**: ela só começa depois que todas as linhas previstas de todos os
  negócios selecionados na execução foram confirmadas vivas, `ATTACHED` e com
  o `public_id` correto (havendo falha, a limpeza é adiada com nota no log).
  Antes de apagar, a fixture consulta **globalmente por `public_id`** se ainda
  existe alguma linha viva; a âncora mantém o legado dela (é o asset 1:1 dela)
  e só **órfãos** são apagados;
- **reconciliação com o storage**: nessa mesma segunda fase o adaptador do
  showcase **lista** (`listPrivateObjectIds`) os assets do namespace exclusivo
  da fixture em cada tenant demo e apaga os que não têm nenhuma linha viva —
  cobre o caso de um refresh que trocou o id de uma linha futura e deixou o
  asset do id anterior no Cloudinary. O filtro é o prefixo
  `agendaja/{shopId}/reference-images/d1a0b030-`, portanto referências criadas
  pelo produto no mesmo tenant ficam **fora** do alcance da limpeza;
- **âncora**: as imagens do negócio ficam no atendimento **concluído mais
  recente** dentro da folga de retenção (60 dias): `CONFIRMED`/`CHECKED_IN` são
  recriados pelo seed e `CANCELLED` tem a imagem removida na hora pelo cron de
  retenção;
- **cancelamento real não é desfeito pelo seed**: o cancelamento público marca
  o atendimento `CANCELLED`, a linha fica `DELETED` com `deletedAt` e o asset
  privado da linha é removido. Uma reexecução preserva esse estado e pode
  completar a cobertura futura com **outro** agendamento/linha; ela não
  ressuscita a linha apagada nem limpa `deletedAt`. Para recriar o mesmo
  atendimento, use a restauração explícita do fixture (`--purge --confirm` e
  novo seed), nunca uma alteração manual de `deletedAt`;
- **cobertura futura**: ~**30–40%** dos agendamentos `CONFIRMED`/`CHECKED_IN`
  da janela **hoje + 3 dias** recebem referência (meta 35%, contagem dentro da
  faixa sempre que existe inteiro que caiba nela). Cada agendamento coberto
  recebe **1..3** referências (teto do produto: 5), no máximo **uma por
  arquivo** — a mesma foto não se repete dentro do mesmo agendamento. Hoje
  `exemplos/` tem 1 imagem por pasta (tatuagem tem 2), então sai 1 referência
  por agendamento (2 na tatuagem);
- a escolha é **determinística** (hash do par negócio+agendamento): o mesmo
  banco gera sempre o mesmo subconjunto, e a ordem de leitura do banco não
  muda o resultado;
- falhas de upload/gravação **não derrubam** o seed (entram na contagem
  `failed` do relatório);
- a saída do seed/verify traz a tabela **Imagens de referência** (por negócio,
  com o total, as **concluídas** e as **futuras**) e o log do seed mostra
  **assets antes → depois**, linhas `ATTACHED`, migradas, legados
  detectados/removidos, obsoletos detectados/removidos, não ressuscitadas e
  reusos;
- o `--purge` apaga também os assets privados (`deletePrivateObject`) antes do
  cascade das linhas — nada fica órfão no Cloudinary.

## Verificação automatizada

```bash
SEED_DEMO=true SEED_DEMO_SHOWCASE_PASSWORD='<senha>' \
  npm run prisma:seed:demo-showcase -- --verify \
  --api=http://127.0.0.1:3333/api
```

A verificação falha se qualquer item não for verdadeiro:

- todos os 16 tenants existem, estão aprovados e possuem plano Pro;
- agenda sem sobreposição e com o padrão viva/cheio esperado;
- receita do mês atual **estritamente maior** que a do mês anterior;
- login real do owner e Bearer válido;
- HTTP 200 nas telas privadas aplicáveis: agenda, CRM, caixa, estoque, vendas
  e metas;
- `LAW_FIRM` é N/A em estoque/vendas por `segmentModuleGuard`;
- HEAD 200 e `Content-Type: image/*` para logo e capa;
- zero chave de ledger duplicada, zero `Payment.providerPaymentId` e zero
  review/convite em `LAW_FIRM`;
- **ofertas** (segmento sem publicidade restrita): combo e promoção no DB,
  promoção com `usedCount > 0`, `GET /offers` público com combos e promoções
  e `POST /pricing/preview` autenticado devolvendo linhas do combo (segmento
  sem ofertas não pode ter combo/promoção); em segmento `advertisingRestricted`
  (`LAW_FIRM`) o `GET /offers` precisa responder **403** por política;
- **imagens de referência**: contagem coerente (total = concluídas + futuras),
  **1 asset por linha** (nenhum `public_id` compartilhado), **Cloudinary ==
  banco** (os assets do namespace `d1a0b030-` listados no storage são
  exatamente os `public_id`s das linhas vivas — nenhum ausente e nenhum
  obsoleto) e **HEAD 200** (sem corpo) em cada URL **assinada** via
  `createSignedImageUrl`.

As duas falhas **pré-existentes** (sobreposição de agenda e receita mês a
mês — ver `frontend/BACKLOG-TECNICO.md`) são coletadas por negócio em vez de
abortar no primeiro: todas as demais checagens rodam e os relatórios parciais
são impressos antes do exit ≠ 0 (`DemoShowcaseVerificationError`).

A saída inclui tabela dos 16 negócios, URLs, contagens operacionais,
contagens financeiras/CRM, matriz 16×6, logins e roteiro recomendado.

## Limpeza

```bash
# DRY-RUN: informa o que seria removido.
SEED_DEMO=true npm run prisma:seed:demo-showcase -- --purge

# Remoção efetiva, restrita aos tenants demo selecionados.
SEED_DEMO=true npm run prisma:seed:demo-showcase -- --purge --confirm
```

O purge remove os tenants selecionados, dados derivados, referências de
tráfego e imagens no storage. O DRY-RUN imprime o plano real, restrito aos
UUIDs fixture: combos, promoções, linhas e assets privados de referência e
`combo_items` removidos em cascata (com a contagem de órfãos), fotos de
galeria e de produto da fase de mídia, além de uma linha por tenant; o
`--confirm` executa o mesmo recorte e relata os resíduos.

**Fase de mídia**: o purge só apaga par **UUID + `public_id` exatos**
(`isDemoMediaGalleryFixtureRow` para `PostMedia`, `demoMediaProductFixturePublicId`
para `Product`) e só chama `deleteObject` em assets sob a raiz
`demo-showcase/` (`isDemoMediaFixtureAsset`) — mídia enviada pela própria API
(`posts-media/…`) ou de terceiros nunca entra no recorte. `--purge` não aceita
`--images`/`--media` (a fase é pulada; repita o purge sem a flag).

Dependentes com FK `RESTRICT` são removidos
primeiro; a auditoria final consulta dinamicamente todas as tabelas com
`barbershopId`. `--only` limita a limpeza a um id ou segmento. Dados de
negócios não-demo não são tocados.

## Limitações e decisões

- Pagamentos e convites são fixtures locais: não simulam webhook, não chamam
  provedor e não enviam e-mail.
- A agenda é sintética e determinística, mas usa a data/hora atual de São Paulo
  para o estado vivo.
- Não são inventados campos que não existem no schema, como aniversário, VIP,
  cargo/especialidade ou descrição própria do negócio.
- Eventos CRM, ledger, pagamentos e estados terminais são imutáveis; replay
  reutiliza o registro existente. Isso inclui as **datas especiais**: um
  agendamento terminal planejado num dia que depois vira "dia vivo/cheio"
  sobrevive ao refresh (que só apaga `CONFIRMED`/`CHECKED_IN`) e faz o
  `--verify` falhar em "agenda viva/cheio" — remova a linha residual e rode
  `--refresh` para o plano especial recriá-la com o status correto.
- O `--verify` exige acesso Pro estável e uma API local real; ele não simula
  uma resposta de tela.
- URLs de Cloudinary mantêm o `publicId` fixo e adicionam cache-bust por
  versão.

## Testes

```bash
NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck
NODE_OPTIONS=--max-old-space-size=4096 npx vitest run \
  scripts/seed-demo-showcase.spec.ts \
  scripts/demoShowcaseCloudinaryStorage.spec.ts \
  src/shared/utils/demoShowcaseSeed.spec.ts \
  src/shared/utils/demoShowcaseDensity.spec.ts \
  src/shared/utils/demoShowcaseFinancial.spec.ts \
  src/shared/utils/demoShowcaseAssets.spec.ts \
  src/shared/utils/demoShowcaseOffers.spec.ts \
  src/shared/utils/demoShowcaseReferenceImages.spec.ts \
  src/shared/utils/demoShowcaseLocalStorage.spec.ts
npm run docs:check
```
