# POST_DESIGN_CREATIVE_BRIEF — Briefing criativo da Fase A

> **Status:** contrato de entrada da Fase A do Design v3.
> **Escopo:** 23 segmentos reais do backend, sistema de estilo rico e primeiro lote
> de até quatro famílias procedurais.
> **Regra de ouro:** este briefing é **aditivo**. As 23 peles, os 10 layouts, as
> 230 chaves, versões, paletas, fundos, miniaturas e entradas já existentes
> permanecem inalterados. Os perfis de estilo deste documento são uma camada
> nova; não renomeiam nem reclassificam as peles legadas.

## 1. Fontes de verdade

O briefing foi derivado dos contratos executáveis, não de exemplos avulsos:

- segmentos, grupos, vocabulário, categorias, serviços e notas de conformidade:
  `src/shared/segments/index.ts` (`SEGMENT_CONFIGS`);
- peles, paletas legadas, ícones, vocabulário e fallback de foto:
  `src/modules/posts/templates/_design/skins.ts` e `skins/<segment>.ts`;
- famílias e contratos do catálogo:
  `src/modules/posts/templates/_design/families.ts` e `spec.ts`;
- pares tipográficos e licenças:
  `src/modules/posts/templates/_design/fontPairs.ts` e
  `src/modules/posts/templates/assets/fonts/*-OFL.txt`.

Os 23 segmentos usados abaixo são, sem abreviação:

`BARBERSHOP`, `HAIR_SALON`, `BEAUTY_STUDIO`, `NAIL_STUDIO`,
`LASH_BROW_STUDIO`, `AESTHETICS`, `SPA`, `PETSHOP`, `MAKEUP_STUDIO`,
`PHYSIOTHERAPY`, `NUTRITION`, `PSYCHOTHERAPY`, `VETERINARY`, `CAR_WASH`,
`AUTO_REPAIR`, `PHOTO_STUDIO`, `TATTOO_PIERCING`, `COACHING`,
`PRIVATE_CLASSES`, `TECH_SUPPORT`, `HOME_SERVICES`, `LAW_FIRM` e `OTHER`.

## 2. Invariantes de conteúdo, marca e conformidade

### 2.1 Regra de ouro

- Um bloco sem dado do dono não renderiza, não reserva espaço e não recebe
  texto, serviço, preço, promoção, selo, validade, combo ou CTA inventado.
- Serviços têm no máximo 8 itens; nomes, preços e ícones são literalmente os
  dados enviados pelo dono.
- Fotos, logos, QR e contatos pertencem ao dono; nenhum asset decorativo é
  apresentado como trabalho do estabelecimento.
- A personalização não cria camada livre: só altera tokens delimitados no §5.
- Todo texto passa pelo mesmo sanitizador de glifos; emoji/CJK não entram na
  arte.

### 2.2 Restrições por segmento

- `PHYSIOTHERAPY`, `NUTRITION` e `PSYCHOTHERAPY` são saúde regulada. O
  `complianceNote` real é: “O sistema organiza agenda e relacionamento com
  clientes. Não é prontuário clínico e não substitui documentação profissional
  regulada.” O briefing e as famílias não prometem nem sugerem diagnóstico,
  cura, recuperação garantida, resultado clínico, medicação, procedimento,
  sintoma, caso clínico, emagrecimento ou segurança sem avaliação profissional;
  antes/depois é proibido.
- `LAW_FIRM` é `advertisingRestricted: true`. O sistema organiza agenda,
  clientes e honorários; não substitui análise jurídica. O conteúdo deve ser
  validado pelo dono conforme as regras da OAB aplicáveis. A arte não exibe
  preço, promoção, validade promocional, nota, reputação, oferta, caso,
  resultado ou promessa de ganho; serviços aparecem somente como nome/área.
- **Antes/depois:** bloqueado em todos os segmentos no primeiro lote. Uma
  família futura só poderá declarar `before-after` mediante lista explícita
  por segmento e revisão de conformidade; a simples existência do bloco no
  contrato não o autoriza.
- Fotos em saúde não devem sugerir diagnóstico, procedimento ou estado
  clínico. Fotos em advocacia não devem sugerir cliente, caso, resultado ou
  atendimento.

## 3. Sistema visual do briefing

### 3.1 Perfis de paleta por segmento

Cada segmento recebe três modos: **claro**, **escuro** e **vibrante**. Os
valores abaixo usam `bg = panel`; `accent`, `text` e `muted` têm contraste
mínimo de 4,50:1 contra `bg` e `panel`. O menor contraste do perfil aparece
entre parênteses. O perfil é um token novo; as três paletas de cada pele
legada permanecem intactas.

| Perfil | Fundo/painel | Destaque | Texto | Secundário | Contraste mínimo |
|---|---|---|---|---|---:|
| claro | `#F4EFE6` | `#8A5A2B` | `#221B12` | `#6F6455` | 5,05:1 |
| escuro | `#0E1116` | `#3DDC97` | `#EAF2FF` | `#8B97A7` | 6,38:1 |
| vibrante | `#171208` | `#F59E0B` | `#FDF6E3` | `#B8AC93` | 8,31:1 |

> Os valores são **tokens de briefing** para os perfis novos. Para os 230
> designs legados, a resolução continua usando `skin.palettes` exatamente como
> hoje.

### 3.2 Vocabulário tipográfico

Todos os pares abaixo já usam fontes estáticas empacotadas com licença OFL ao
lado do TTF:

| Par | Título | Corpo | Aplicação |
|---|---|---|---|
| `montserrat-inter` | Montserrat | Inter | informational, técnico, limpo |
| `playfair-poppins` | Playfair Display | Poppins | editorial, beleza, sofisticação |
| `bebas-oswald` | Bebas Neue | Oswald | impactante, automotivo, técnico |
| `dmserif-poppins` | DM Serif Display | Poppins | sereno, wellness, editorial |
| `anton-barlow` | Anton | Barlow Condensed | display forte, condensado |
| `playfair-barlow` | Playfair Display | Barlow Condensed | editorial condensado |

Nenhuma fonte de sistema, CDN, API externa ou arquivo sem licença entra no
motor.

### 3.3 Vocabulário compositivo

As quatro composições do primeiro lote são distintas por estrutura, não apenas
por cor:

1. **Grade modular** — grade assimétrica, cartões empilhados, grande espaço
   negativo e leitura editorial.
2. **Ticket de serviços** — painel estreito com linhas, separadores e borda
   perfurada; foco em lista e oferta.
3. **Spotlight circular** — foco circular/central com headline e blocos em
   ancoras opostas.
4. **Faixa editorial** — banda diagonal ou horizontal que organiza a chamada,
   com tipografia de display.

Cada segmento recebe **três composições recomendadas** abaixo. As famílias
podem ser combinadas com os três perfis, os dois pares recomendados e os
tokens de estilo do §5, respeitando os gates do segmento.

## 4. Briefing por segmento

### 4.1 `BARBERSHOP` — Barbearia

- **Base real:** cortes; barba. Serviços: Corte, Barba, Corte + barba,
  Sobrancelha, Pigmentação de barba.
- **Vocabulário visual:** precisão, lâmina, metal, clássico, rotina, acabamento,
  barbearia de bairro.
- **Motivos e formas:** listras finas de navalha, grade técnica, arco, cantos recortados e selo circular discreto.
- **Ícones:** `scissors`, `wrench`, `sparkles`, `calendar-days`, `gift`, `map-pin`, `badge-percent`, `target`.
- **Paletas:**
  - clara — Marfim editorial: `#F4EFE6` / `#8A5A2B` / `#221B12` / `#6F6455` (5,05:1);
  - escura — Grafite neon: `#0E1116` / `#3DDC97` / `#EAF2FF` / `#8B97A7` (6,38:1);
  - vibrante — Dourado escuro: `#171208` / `#F59E0B` / `#FDF6E3` / `#B8AC93` (8,31:1).
- **Fontes:** `montserrat-inter` (funcional e legível); `anton-barlow` (display
  de barbearia).
- **Composições:** Grade modular de cortes e horários; Spotlight circular com monograma ao centro e serviços em âncoras opostas; Faixa editorial em diagonal com chamada, preço e agenda.
- **Evitar:** estética de barbearia genérica sem preço/ferramenta real; texto
  sobrepor ao asset; símbolos obsoletos; promessas de resultado rápido.

### 4.2 `HAIR_SALON` — Salão de cabelo

- **Base real:** cabelo; coloração; tratamento. Serviços: Corte feminino, Corte
  masculino, Escova, Coloração, Mechas, Hidratação, Progressiva.
- **Vocabulário visual:** corte, cor, brilho, acabamento, transformação,
  autoria.
- **Motivos e formas:** ondas topográficas, pinceladas em arco, grade de autorias, círculo de foco e fita de destaque.
- **Ícones:** `scissors`, `brush`, `wind`, `sparkles`, `calendar-days`, `clock`, `gift`, `map-pin`.
- **Paletas:**
  - clara — Marfim suave: `#F7F1EA` / `#9A415D` / `#291F24` / `#6A5960` (5,69:1);
  - escura — Carbono dourado: `#17141A` / `#D6A85F` / `#FFF8F0` / `#C2B5C3` (8,36:1);
  - vibrante — Rosé editorial: `#4A1F31` / `#F3B6C8` / `#FFF3F7` / `#E3BBCB` (7,99:1).
- **Fontes:** `playfair-poppins` (editorial); `playfair-barlow` (editorial mais
  condensado).
- **Composições:** Grade modular de corte, cor e tratamento; Ticket de serviços em linhas com acabamento editorial; Spotlight circular com foco no título e serviços nas âncoras laterais.
- **Evitar:** antes/depois sem lista explícita; degradê de cor sem relação com a
  paleta; excesso de borboletas/flores; texto genérico de “transformação”.

### 4.3 `BEAUTY_STUDIO` — Studio de beleza

- **Base real:** estética facial; corpo. Serviço: Limpeza de pele.
- **Vocabulário visual:** cuidado, ritual, precisão, pele, calma, acabamento,
  dedicação.
- **Motivos e formas:** blobs orgânicos suaves, pétalas abstratas, arco, textura de papel e círculo de ritual.
- **Ícones:** `sparkles`, `brush`, `flower-2`, `heart`, `clock`, `calendar-days`, `gift`, `map-pin`.
- **Paletas:**
  - clara — Champanhe: `#F4E9DF` / `#A64B66` / `#2B211F` / `#705E58` (4,60:1);
  - escura — Rosé noturno: `#26131F` / `#E89AB4` / `#FFF4F8` / `#D2AEBB` (8,13:1);
  - vibrante — Sálvia suave: `#1F3029` / `#83C9A9` / `#F2F8F1` / `#ABC2B4` (7,20:1).
- **Fontes:** `dmserif-poppins` (ritual/editorial); `playfair-poppins`
  (sofisticação).
- **Composições:** Grade modular de cuidados e horários; Spotlight circular com halo de ritual; Faixa editorial horizontal para destaque de serviço e contato.
- **Evitar:** promessas universais de pele; antes/depois; usurpação de
  linguagem médica; excesso de “spa” para studio de beleza.

### 4.4 `NAIL_STUDIO` — Manicure e nails

- **Base real:** unhas naturais; alongamento; design. Serviços: Manicure,
  Pedicure, Esmaltação em gel, Alongamento em fibra, Alongamento em gel, Nail
  art, Remoção.
- **Vocabulário visual:** precisão, cor, brilho, assimetria, delicadeza,
  acabamento, duração.
- **Motivos e formas:** pontos de esmalte, confete controlado, blob assimétrico, círculo de mão e cantos suaves.
- **Ícones:** `hand`, `brush`, `gem`, `sparkles`, `flower-2`, `clock`, `calendar-days`, `gift`.
- **Paletas:**
  - clara — Nude suave: `#F2E4DA` / `#A53F5C` / `#2D1D20` / `#705C59` (4,87:1);
  - escura — Ameixa: `#281622` / `#E797B5` / `#FFF1F6` / `#CDAEBB` (7,73:1);
  - vibrante — Menta fresca: `#172A25` / `#6DCCAA` / `#EFFAF5` / `#A6C4B8` (7,79:1).
- **Fontes:** `montserrat-inter` (precisão); `playfair-poppins` (editorial).
- **Composições:** Spotlight circular com detalhe central e opções ao redor; Grade modular de designs e durações; Ticket de serviços com linhas finas e divisórias.
- **Evitar:** mão estilizada como foto sem consentimento; excesso de glitter
  como textura aditiva; nomenclatura incompatível com o serviço real.

### 4.5 `LASH_BROW_STUDIO` — Cílios e sobrancelhas

- **Base real:** cílios; sobrancelhas. Serviços: Extensão de cílios, Design de
  sobrancelha.
- **Vocabulário visual:** olhar, precisão, naturalidade, simetria, delicadeza,
  acabamento, confiança.
- **Motivos e formas:** arco, ondas suaves, grade de simetria, círculo de foco e pontos delicados.
- **Ícones:** `eye`, `brush`, `sparkles`, `heart`, `clock`, `calendar-days`, `gift`, `map-pin`.
- **Paletas:**
  - clara — Areia sofisticada: `#F5EEE5` / `#7656A6` / `#2A2220` / `#6C5D57` (5,00:1);
  - escura — Meia-noite violeta: `#131B2D` / `#B69CFF` / `#F5F7FF` / `#B8C3D8` (7,52:1);
  - vibrante — Rosé delicado: `#3A1E2B` / `#F0AFC8` / `#FFF1F6` / `#D7B7C3` (8,18:1).
- **Fontes:** `playfair-poppins` (sofisticação); `dmserif-poppins` (editorial
  sereno).
- **Composições:** Spotlight circular com olhar abstrato e chamadas laterais; Grade modular de atendimento e agenda; Faixa editorial para título e dois blocos ancorados.
- **Evitar:** olhos/antes-depois sem lista explícita; promessa de permanência;
  metadados ou linguagem que sugira procedimento; beleza como pressão.

### 4.6 `AESTHETICS` — Estética

- **Base real:** facial; corporal. Serviço: Peeling.
- **Vocabulário visual:** protocolo, avaliação, pele, naturalidade, técnica,
  higiene, dedicado.
- **Motivos e formas:** ondas delicadas, grade organizada, arco, textura de papel e círculo técnico.
- **Ícones:** `sparkles`, `droplet`, `flower-2`, `heart`, `leaf`, `syringe`, `clock`, `calendar-days`.
- **Paletas:**
  - clara — Off-white suave: `#F4F2EE` / `#9B4861` / `#242326` / `#69666A` (5,06:1);
  - escura — Grafite clínico: `#17191D` / `#69D0C7` / `#F7F7F8` / `#B7BBC3` (9,14:1);
  - vibrante — Vinho elegante: `#351621` / `#E58DAB` / `#FFF2F6` / `#D2AAB8` (6,78:1).
- **Fontes:** `montserrat-inter` (clínico/limpo); `playfair-barlow` (editorial
  disciplinado).
- **Composições:** Grade modular de protocolo e agenda; Spotlight circular com bloco central; Faixa editorial com chamada e dados de atendimento.
- **Evitar:** afirmações clínicas; antes/depois; desenhos de agulha/seringa
  como prova; resultados garantidos.

### 4.7 `SPA` — Spa e massagem

- **Base real:** massagem; relaxamento. Serviço: Massagem relaxante.
- **Vocabulário visual:** pausa, respiração, calor, água, folha, silêncio,
  ritual.
- **Motivos e formas:** ondas, blobs de água, folhas abstratas, arco, grão suave e círculos concêntricos.
- **Ícones:** `flower-2`, `droplet`, `droplets`, `leaf`, `sun`, `wind`, `heart`, `clock`.
- **Paletas:**
  - clara — Areia relaxante: `#EFE5D6` / `#356A57` / `#29251F` / `#6D6253` (4,78:1);
  - escura — Floresta serena: `#122820` / `#86C9A6` / `#F0F8F2` / `#A9C4B6` (8,09:1);
  - vibrante — Índigo profundo: `#1D263B` / `#9DB4E8` / `#F3F6FF` / `#B6C1D8` (7,27:1).
- **Fontes:** `dmserif-poppins` (sereno); `playfair-poppins` (editorial).
- **Composições:** Spotlight circular com respiro central; Grade modular de rituais e horários; Faixa editorial horizontal sobre ondas procedurais.
- **Evitar:** promessas médicas; folha/coral como “cura”; excesso de vapor
  translúcido; antes/depois.

### 4.8 `PETSHOP` — Petshop

- **Base real:** banho; tosa; cuidados. Serviços: Banho, Tosa higiênica, Tosa
  completa, Banho + tosa, Hidratação de pelagem, Corte de unhas, Limpeza de
  ouvidos.
- **Vocabulário visual:** carinho, rotina, pet, abrigo, limpeza, confiança,
  familiaridade.
- **Motivos e formas:** patinhas em pontos, ondas de banho, grade de cuidados, blob orgânico e selo arredondado.
- **Ícones:** `paw-print`, `dog`, `cat`, `bone`, `heart`, `calendar-days`, `gift`, `map-pin`.
- **Paletas:**
  - clara — CremePET: `#FFF3E6` / `#B84A27` / `#2B211C` / `#6E5D51` (4,75:1);
  - escura — Azul sereno: `#172A3A` / `#6CB8D8` / `#F2F8FF` / `#ACC1D3` (6,64:1);
  - vibrante — Rosado acolhedor: `#40202B` / `#EC8FAC` / `#FFF2F6` / `#D8B4C0` (6,23:1).
- **Fontes:** `montserrat-inter` (amigável); `anton-barlow` (display alegre).
- **Composições:** Grade modular de banho, tosa e cuidados; Spotlight circular com marca e serviços em cartões; Ticket de serviços com divisórias e linhas.
- **Evitar:** animal humanizado como serviço; medo/intimidação; promessas de
  comportamento; antes/depois de pelagem.

### 4.9 `MAKEUP_STUDIO` — Maquiagem e penteado

- **Base real:** maquiagem; cabelo. Serviços: Maquiagem social, Maquiagem
  noiva, Penteado.
- **Vocabulário visual:** cor, ocasião, pele, produção, finalização, brilho,
  autoria.
- **Motivos e formas:** confete controlado, pontos de pincel, blob de cor, arco de moldura e grade de ocasião.
- **Ícones:** `palette`, `brush`, `sparkles`, `camera`, `heart`, `gift`, `calendar-days`, `map-pin`.
- **Paletas:**
  - clara — Porcelana: `#F2EAE5` / `#9B415B` / `#2B2022` / `#705C60` (5,22:1);
  - escura — Preto e dourado: `#17120E` / `#E9B44C` / `#FFF8EE` / `#C5B5A5` (9,32:1);
  - vibrante — Rosa intenso: `#3B1F2A` / `#F0A7BE` / `#FFF2F7` / `#D9B5C1` (7,75:1).
- **Fontes:** `playfair-poppins` (editorial); `dmserif-poppins` (display).
- **Composições:** Grade modular de ocasiões e produção; Spotlight circular com paleta e chamada; Faixa editorial com título display e agenda.
- **Evitar:** rosto de modelo como prova universal; antes/depois; filtros
  incorporados; promessa de não desbotar.

### 4.10 `PHYSIOTHERAPY` — Fisioterapia e quiropraxia

- **Base real:** sessões; avaliação. Serviços: Sessão de fisioterapia, Sessão de
  quiropraxia, Avaliação inicial.
- **Vocabulário visual:** movimento, avaliação, orientação, retorno, cuidado,
  direção, constância.
- **Motivos e formas:** grade de movimento, linhas topográficas, arco, círculo direcional e divisórias neutras.
- **Ícones:** `activity`, `heart-pulse`, `stethoscope`, `bone`, `scale`, `hand`, `calendar-days`, `map-pin`.
- **Paletas:**
  - clara — Claro clínico: `#EAF2F2` / `#176B78` / `#1E292B` / `#5D6B6C` (4,88:1);
  - escura — Azul movimento: `#13212B` / `#57C4D9` / `#F3FAFD` / `#B2C5CF` (8,05:1);
  - vibrante — Verde vitalidade: `#172D26` / `#62C59A` / `#EFF9F4` / `#AAC4B8` (6,93:1).
- **Fontes:** `montserrat-inter` (clínico); `anton-barlow` (display forte).
- **Composições:** Grade modular de sessões e avaliação; Spotlight circular sem anatomia ou estado clínico; Faixa editorial para agenda, localização e contato.
- **Restrições:** saúde regulada; usar o `complianceNote` real; não usar
  `before-after`, diagnóstico, cura, recuperação garantida, escala de dor,
  risco, patologia, medicação ou resultado clínico. A foto é contextual, nunca
  prova de procedimento/estado.
- **Evitar:** anatomia clínica como promessa; “milagre”; antes/depois.

### 4.11 `NUTRITION` — Nutrição

- **Base real:** consultas; acompanhamento. Serviços: Consulta de nutrição,
  Consulta de retorno.
- **Vocabulário visual:** alimentação, equilíbrio, hábito, acompanhamento,
  energia, constância.
- **Motivos e formas:** ondas respiratórias, grade alimentar, folha abstrata, arco e textura de papel.
- **Ícones:** `salad`, `apple`, `scale`, `utensils`, `leaf`, `droplet`, `calendar-days`, `target`.
- **Paletas:**
  - clara — Creme natural: `#F3EDE0` / `#426F38` / `#29251E` / `#6D6354` (5,05:1);
  - escura — Verde essencial: `#14261F` / `#71D09E` / `#F2FAF5` / `#A9C4B5` (8,46:1);
  - vibrante — Laranja vibrante: `#3A2118` / `#F09A54` / `#FFF3EA` / `#D8BBA8` (6,70:1).
- **Fontes:** `montserrat-inter` (acessível); `dmserif-poppins` (editorial).
- **Composições:** Grade modular de consultas e retorno; Spotlight circular com bloco abstrato e respiro; Faixa editorial com chamada neutra.
- **Restrições:** saúde regulada; usar o `complianceNote` real; não prometer
  emagrecimento, cura, resultado metabólico, segurança sem avaliação ou
  adequação clínica. Antes/depois, peso, corpo antes/depois e plano de
  alimentação são bloqueados.
- **Evitar:** dieta milagrosa; culpabilização corporal; “resultado garantido”.

### 4.12 `PSYCHOTHERAPY` — Psicologia e terapia

- **Base real:** sessões. Serviço: Sessão de terapia.
- **Vocabulário visual:** escuta, acolhimento, privacidade, presença, cuidado,
  horizonte, segurança.
- **Motivos e formas:** círculos concêntricos de escuta, ondas, grade privada, arco e grão discreto.
- **Ícones:** `brain`, `heart`, `flower-2`, `sparkles`, `users`, `calendar-days`, `clock`, `target`.
- **Paletas:**
  - clara — Creme acolhedor: `#F1EDE8` / `#6C5F91` / `#292624` / `#6B625D` (4,89:1);
  - escura — Azul sereno: `#1B2730` / `#85C4D9` / `#F2F7FA` / `#B5C2CB` (7,90:1);
  - vibrante — Lavanda suave: `#2C243A` / `#B6A1E8` / `#F8F4FF` / `#C5B9D7` (6,51:1).
- **Fontes:** `dmserif-poppins` (acolhedor); `playfair-barlow` (editorial sóbrio).
- **Composições:** Grade modular de acolhimento e agenda; Spotlight circular com áreas amplas e limpas; Faixa editorial sóbria para chamada e contato.
- **Restrições:** saúde regulada; usar o `complianceNote` real; não expor
  caso, sintoma, diagnóstico, trauma, medicação ou “cura”; foto não deve
  representar sessão real identificável; antes/depois é proibido.
- **Evitar:** diagnóstico; promessas de cura; linguagem de “transformação
  garantida”.

### 4.13 `VETERINARY` — Veterinária

- **Base real:** consultas; procedimentos. Serviços: Consulta veterinária,
  Vacinação, Banho terapêutico.
- **Vocabulário visual:** cuidado, preventiva, pet, acolhimento, segurança,
  rotina, atenção.
- **Motivos e formas:** arco, grade de cuidados, ondas, círculo de atenção e pontos de patinha.
- **Ícones:** `stethoscope`, `paw-print`, `dog`, `cat`, `syringe`, `bone`, `calendar-days`, `heart-pulse`.
- **Paletas:**
  - clara — Creme acolhedor: `#F0EDE5` / `#34745E` / `#262521` / `#68635B` (4,72:1);
  - escura — Clínica verde: `#123027` / `#5BC694` / `#EFF9F4` / `#AAC8BA` (6,73:1);
  - vibrante — Azul clínico: `#162938` / `#66B9D8` / `#F0F8FC` / `#ADC2CF` (6,74:1).
- **Fontes:** `montserrat-inter` (clínico); `anton-barlow` (display).
- **Composições:** Grade modular de consultas e cuidados; Spotlight circular com serviço ao centro; Ticket de serviços com linhas e divisórias.
- **Evitar:** diagnóstico/cura garantida; procedimento invasivo como prova;
  antes/depois; imagem que sugira animais machucados.

### 4.14 `CAR_WASH` — Lava jato

- **Base real:** lavagem; estética. Serviços: Lavagem simples, Lavagem completa,
  Enceramento.
- **Vocabulário visual:** brilho, água, precisão, fluxo, renovação, cuidado,
  proteção.
- **Motivos e formas:** ondas de fluxo, listras diagonais, grade de etapas, círculo de brilho e cantos cortados.
- **Ícones:** `car`, `droplet`, `droplets`, `sparkles`, `clock`, `map-pin`, `calendar-days`, `gift`.
- **Paletas:**
  - clara — Prata limpa: `#E8ECEF` / `#0F6688` / `#20272C` / `#5E6970` (4,74:1);
  - escura — Azul profundo: `#102433` / `#4BC4E8` / `#EFF9FF` / `#ACC3D1` (7,84:1);
  - vibrante — Grafite brilho: `#171B1E` / `#6AD3E6` / `#F1F6F8` / `#B4BDC2` (9,08:1).
- **Fontes:** `bebas-oswald` (display); `montserrat-inter` (informacional).
- **Composições:** Faixa editorial diagonal com fluxo e chamada; Grade modular de lavagem e etapa; Spotlight circular com brilho e serviços ao redor.
- **Evitar:** carro de terceiro sem autorização como portfólio; poluição como
  estética; promessa de “volta ao zero”; antes/depois.

### 4.15 `AUTO_REPAIR` — Mecânica e oficina

- **Base real:** manutenção; revisão. Serviços: Troca de óleo, Revisão
  periódica, Alinhamento e balanceamento.
- **Vocabulário visual:** precisão, motor, segurança, confiança, diagnóstico,
  oficina, técnica.
- **Motivos e formas:** grade técnica, linhas topográficas, listras de sinalização, cantos recortados e círculos de foco.
- **Ícones:** `wrench`, `car`, `hammer`, `plug`, `clock`, `calendar-days`, `map-pin`, `target`.
- **Paletas:**
  - clara — Prata oficina: `#EEF1F3` / `#B33A2B` / `#202326` / `#5F676D` (5,08:1);
  - escura — Grafite oficina: `#17191C` / `#F2B84B` / `#F4F5F6` / `#B6BBC0` (9,11:1);
  - vibrante — Vermelho mecânico: `#35171A` / `#F26B6B` / `#FFF0F1` / `#D7AFB3` (5,50:1).
- **Fontes:** `bebas-oswald` (display); `anton-barlow` (condensado).
- **Composições:** Faixa editorial técnica com chamada e prazo; Grade modular de manutenção e revisão; Ticket de serviços com lista e divisórias.
- **Evitar:** diagnóstico mecânico inventado; peça/serviço não informado;
  medo; garantia de segurança; antes/depois.

### 4.16 `PHOTO_STUDIO` — Fotografia

- **Base real:** ensaio; evento. Serviços: Ensaio fotográfico, Cobertura de
  evento.
- **Vocabulário visual:** luz, momento, enquadramento, história, autoria,
  detalhe, memória.
- **Motivos e formas:** grade de contato, anéis de abertura, linhas topográficas, arco e círculo de enquadramento.
- **Ícones:** `camera`, `aperture`, `sparkles`, `clock`, `map-pin`, `calendar-days`, `gift`, `heart`.
- **Paletas:**
  - clara — Gelo moderno: `#EEF1F3` / `#2F6FA8` / `#202326` / `#61686E` (4,67:1);
  - escura — Preto estúdio: `#151515` / `#F0C94A` / `#FAFAFA` / `#BDBDBD` (9,72:1);
  - vibrante — Vinho editorial: `#321C24` / `#E58AAB` / `#FFF3F7` / `#D4B3BD` (6,45:1).
- **Fontes:** `bebas-oswald` (display); `montserrat-inter` (informacional).
- **Composições:** Spotlight circular com enquadramento principal; Grade modular de ensaios e eventos; Faixa editorial para título, data e contato.
- **Evitar:** foto de terceiro como portfólio da loja; antes/depois; moldura
  que simule trabalho de terceiro; texto genérico de “shoot”.

### 4.17 `TATTOO_PIERCING` — Tatuagem e piercing

- **Base real:** tatuagem; piercing. Serviços: Sessão de tatuagem, Aplicação de
  piercing.
- **Vocabulário visual:** traço, autoria, pele, detalhe, assimetria, individualidade,
  permanência, expressão.
- **Motivos e formas:** traços ondulados, blob de tinta, grade de traço, arco e cantos recortados.
- **Ícones:** `pen-tool`, `brush`, `sparkles`, `heart`, `clock`, `calendar-days`, `map-pin`, `target`.
- **Paletas:**
  - clara — Papel quente: `#F2EAE4` / `#9B3340` / `#29201E` / `#695C57` (5,40:1);
  - escura — Preto tinta: `#151515` / `#E65050` / `#F6F4F1` / `#BDB8B2` (4,89:1);
  - vibrante — Couro quente: `#4A2C23` / `#E67F5A` / `#FFF2EA` / `#D8B7A7` (4,50:1).
- **Fontes:** `bebas-oswald` (display); `anton-barlow` (condensado).
- **Composições:** Spotlight circular com traço abstrato; Faixa editorial de alta presença; Grade modular de autoria, sessão e agenda.
- **Evitar:** dor como publicidade; procedimento sem informação; tatuagem de
  terceiro sem autorização; antes/depois.

### 4.18 `COACHING` — Consultoria e coaching

- **Base real:** sessões. Serviços: Sessão de consultoria, Sessão de
  acompanhamento.
- **Vocabulário visual:** direção, próximo passo, meta, clareza, estratégia,
  crescimento, acompanhamento.
- **Motivos e formas:** topografia de caminhos, listras diagonais, círculos de meta, grade e fita de progresso.
- **Ícones:** `target`, `trophy`, `users`, `flag`, `heart`, `clock`, `calendar-days`, `badge-percent`.
- **Paletas:**
  - clara — Claro energia: `#EEE9E1` / `#A94925` / `#292722` / `#6C645A` (4,74:1);
  - escura — Grafite meta: `#171A1E` / `#F2B544` / `#F5F7F8` / `#B9C0C6` (9,49:1);
  - vibrante — Azul evolução: `#14263A` / `#5CB9EA` / `#EFF7FF` / `#AFC4D8` (7,00:1).
- **Fontes:** `bebas-oswald` (impacto); `montserrat-inter` (funcional).
- **Composições:** Faixa editorial com próximo passo e chamada; Grade modular de sessões e acompanhamento; Spotlight circular com objetivo e agenda.
- **Evitar:** promessa de riqueza/sucesso; métricas inventadas; depoimento
  fabricado; antes/depois.

### 4.19 `PRIVATE_CLASSES` — Aulas particulares

- **Base real:** aulas. Serviços: Aula particular, Aula experimental.
- **Vocabulário visual:** aprender, ritmo, prática, progresso, presença,
  curiosidade, didática.
- **Motivos e formas:** grade de exercícios, linhas de caderno, ondas de ritmo, arco e cantos suaves.
- **Ícones:** `graduation-cap`, `book-open`, `users`, `calendar-days`, `clock`, `map-pin`, `heart`, `gift`.
- **Paletas:**
  - clara — Creme acolhedor: `#F1EDE4` / `#8A4F68` / `#292722` / `#6C645A` (4,98:1);
  - escura — Azul aprendizado: `#17243A` / `#6EA8F0` / `#F1F6FF` / `#B5C3D9` (6,31:1);
  - vibrante — Verde progresso: `#193027` / `#68C493` / `#F1FAF4` / `#AEC7B8` (6,63:1).
- **Fontes:** `montserrat-inter` (didático); `dmserif-poppins` (editorial).
- **Composições:** Grade modular de aulas e formatos; Spotlight circular com chamada e agenda; Ticket de serviços com agenda e divisórias.
- **Evitar:** promessa de aprovação/emprego; turma, nível ou resultado
  inventado; asset de sala de aula de terceiro.

### 4.20 `TECH_SUPPORT` — Assistência técnica

- **Base real:** atendimentos; entrega. Serviços: Atendimento técnico, Visita
  técnica.
- **Vocabulário visual:** sinal, dispositivo, clareza, resposta, diagnóstico,
  segurança, suporte.
- **Motivos e formas:** grade de diagnóstico, ondas de sinal, linhas topográficas, círculo de pulso e arco.
- **Ícones:** `cpu`, `monitor`, `plug`, `wifi`, `wrench`, `clock`, `map-pin`, `calendar-days`.
- **Paletas:**
  - clara — Claro limpo: `#EAF1F5` / `#236C91` / `#1F2930` / `#5F6C74` (4,74:1);
  - escura — Grafite técnico: `#10161D` / `#53B8E6` / `#EFF6FC` / `#ABB8C4` (8,11:1);
  - vibrante — Neon digital: `#17201F` / `#4ED59D` / `#F0FFF8` / `#AAC8BC` (8,97:1).
- **Fontes:** `montserrat-inter` (técnico); `bebas-oswald` (display).
- **Composições:** Grade modular de atendimento e visita; Faixa editorial técnica com chamada; Spotlight circular com diagnóstico não técnico e agenda.
- **Evitar:** diagnóstico técnico inventado; promessa de solução imediata;
  expor dado de dispositivo; antes/depois.

### 4.21 `HOME_SERVICES` — Serviços domiciliares

- **Base real:** serviços. Serviços: Diária de limpeza, Visita técnica.
- **Vocabulário visual:** casa, confiança, rotina, cuidado, presença,
  facilidade, profissional.
- **Motivos e formas:** blobs de casa, arco de entrada, grade de checklist, ondas e selo arredondado.
- **Ícones:** `house`, `hand`, `wrench`, `calendar-days`, `clock`, `map-pin`, `gift`, `heart`.
- **Paletas:**
  - clara — Areia acolhedora: `#EFE8DE` / `#2F6B68` / `#2B2722` / `#6D6256` (4,89:1);
  - escura — Azul calmo: `#172A37` / `#5BB7D3` / `#F0F8FC` / `#AFC3CE` (6,44:1);
  - vibrante — Verde casa: `#1A3028` / `#69C895` / `#EFF9F3` / `#AAC6B8` (6,88:1).
- **Fontes:** `montserrat-inter` (funcional); `playfair-poppins` (acolhedor).
- **Composições:** Grade modular de serviços e agenda; Spotlight circular com foco em uma chamada; Ticket de serviços com checklist visual.
- **Evitar:** endereço residencial sem consentimento; entrada/saída de
  residência em foto; promessa de segurança; inventar cobertura/garantia.

### 4.22 `LAW_FIRM` — Advocacia

- **Base real:** consultoria; contencioso. Serviços: Consulta inicial,
  Acompanhamento de processo.
- **Vocabulário visual:** seriedade, clareza, confiança, estrutura, sobriedade,
  escuta, ética.
- **Motivos e formas:** grade sóbria, linhas de estrutura, arco, cantos retos e círculo de selo sem avaliação.
- **Ícones:** `landmark`, `gavel`, `scale`, `book-open`, `calendar-days`, `map-pin`, `clock`, `users`.
- **Paletas:**
  - clara — Pergaminho: `#F0E9DA` / `#73552C` / `#28231B` / `#6B6151` (5,03:1);
  - escura — Azul marinho: `#111E33` / `#D4AF68` / `#F1F6FF` / `#B3C1D7` (8,06:1);
  - vibrante — Vinho sóbrio: `#321720` / `#D4A968` / `#FFF1F4` / `#D1ABB5` (7,56:1).
- **Fontes:** `playfair-poppins` (editorial sóbrio); `playfair-barlow` (mais
  condensado).
- **Composições:** Grade modular de áreas e agenda; Spotlight circular com marca e contato; Faixa editorial sóbria sem promessa comercial.
- **Restrições:** `advertisingRestricted: true`; usar o `complianceNote` real;
  sem preço, promoção, validade, oferta, resultado, caso, cliente,
  depoimento, nota, reputação ou promessa de ganho. A família
  `ticket-servicos`, por ser promocional, não é oferecida publicamente neste
  segmento. Antes/depois é proibido.
- **Evitar:** selo de “especialista”; jurisdição ou título inventado; texto
  genérico de “vença seu caso”; foto de tribunal/cliente identificável.

### 4.23 `OTHER` — Outro

- **Base real:** serviços. Serviço: Serviço.
- **Vocabulário visual:** claro, essencial, adaptável, direto, profissional,
  confiança, versatile.
- **Motivos e formas:** grade, ondas, pontos, blobs e moldura neutra, sempre sem inferir setor.
- **Ícones:** `sparkles`, `calendar-days`, `map-pin`, `gift`, `target`, `heart-pulse`, `camera`, `badge-percent`.
- **Paletas:**
  - clara — Marfim: `#F6F3EC` / `#1F6F5C` / `#20242A` / `#626A73` (4,95:1);
  - escura — Grafite: `#14181C` / `#4F8CFF` / `#F5F7FA` / `#9AA5B1` (5,55:1);
  - vibrante — Vinho: `#2A1216` / `#E8B4C0` / `#FBEFF1` / `#C9A9AE` (8,17:1).
- **Fontes:** `montserrat-inter` (universal); `dmserif-poppins` (editorial).
- **Composições:** Grade modular de serviços; Spotlight circular com marca e chamada; Faixa editorial neutra com agenda e contato.
- **Evitar:** presumir setor, saúde, moda, luxo, promoção ou fotografia;
  inventar categoria/serviço além do dado real.

## 5. Contrato de estilo rico (novo, aditivo)

A personalização é um objeto `style` estrito dentro de `designOverrides`:

```ts
style: {
  palette?: "light" | "dark" | "vibrant";
  background?: {
    pattern?: "none" | "dots" | "lines" | "grid" | "waves";
    texture?: "none" | "grain" | "paper" | "halftone";
    intensity?: number; // 0..100
  };
  frame?: "none" | "line" | "double" | "corners";
  badge?: "pill" | "rect" | "circle" | "ribbon";
  textEffect?: "none" | "shadow" | "soft-shadow" | "outline";
  radius?: number; // 0..48 px
  spacing?: number; // 0.8..1.3 (multiplicador)
}
```

Regras:

- a fonte continua no par tipográfico existente (`fontPair`);
- nudge e visibilidade continuam limitados aos ids editáveis do design;
- não existe `layers`, SVG arbitrário, CSS arbitrário, blur, rotação livre,
  blend mode ou posição absoluta fora do nudge;
- ausência de `style` preserva byte a byte o caminho legado;
- overrides continuam `.strict()` e limitados a 8 KB;
- a chave de cache já inclui o JSON integral dos overrides, portanto estilo,
  paleta, textura e raio invalidam cache corretamente.

## 6. Primeiro lote — quatro famílias

| Família | Composição | Formatos | Promocional | Foto | Promoção/QR | Serviços | Blocos |
|---|---|---|---|---|---|---:|---|
| `grade-modular` | grade assimétrica | square, portrait, story | não | opcional | sim/sim | 0–8 | todos opcionais |
| `ticket-servicos` | ticket perfurado | square, portrait, story | **sim** | opcional | sim/sim | 0–8 | todos opcionais |
| `spotlight-circulo` | foco circular | square, portrait, story | não | opcional | sim/sim | 0–8 | todos opcionais |
| `ribbon-editorial` | faixa display | square, portrait, story | não | opcional | sim/sim | 0–8 | todos opcionais |

Regras das famílias:

- nenhum bloco é obrigatório; uma arte sem dados do dono continua válida e
  sem reservas artificiais;
- foto é opcional: sem foto do dono, a família usa geometria procedural, sem
  inventar imagem de cliente; com foto, respeita tratamento, recorte, focal e
  scrim;
- `services` aceita de 0 a 8 itens e compacta de forma determinística; zero
  serviço não reserva espaço;
- promoção e QR só aparecem quando o dono fornece os dados;
- `LAW_FIRM` não recebe `ticket-servicos` no catálogo público;
- nenhuma família declara `before-after` no lote A;
- cada família acrescenta somente chaves novas; as 230 chaves antigas não são
  renomeadas, versionadas novamente ou removidas.

## 7. QA e entrega por lote

### 7.1 Gate técnico

- baseline compacto e rastreável dos 1.380 hashes v4 fica em
  `src/modules/posts/templates/_design/qa/legacy-design-baseline-v4.json`; o
  relatório bruto aceito tem SHA-256
  `6979dc19804516ac55251f49008241e84021a3d8181b2a617cbe84478d412f9b`;
- após o lote, comparar `designKey + format + profile + SHA-256` dos 230
  designs antigos com o baseline; qualquer hash diferente reprova o lote;
- QA completo sobre catálogo antigo + novo, nos dois perfis e três formatos;
- maintainer: área vazia, contraste AA, 400 KiB, mosaico, dados mínimos,
  publicidade restrita, unicidade SHA e Hamming ≥ 10 no mesmo
  segmento/formato;
- typecheck, testes unitários/integrados/contrato, `npm run docs:check` e
  `git diff --check`;
- OpenAPI permanece retrocompatível: o golden não muda enquanto
  `designOverrides.style` não for publicado após o gate visual;
- nenhum commit/push nesta fase.

### 7.2 Artefatos para revisão humana

- `tmp/contact-sheets/` — folhas determinísticas do catálogo;
- `tmp/review-pack-A/` — no máximo 8 folhas, cobrindo as quatro famílias
  novas, os três formatos e os perfis completo/realista;
- relatório do lote e comparação com o baseline;
- as imagens são geradas por metadados/hashes e **não são abertas
  visualmente** pela automação; a aprovação visual é humana.

## 8. Decisões fechadas

1. As paletas existentes não são renomeadas nem reclassificadas; os perfis
   `light/dark/vibrant` são novos.
2. O lote A contém exatamente quatro famílias, em todos os 23 segmentos.
3. `ticket-servicos` é promocional e fica fora da oferta pública de
   `LAW_FIRM`.
4. Antes/depois fica bloqueado em todo o lote A.
5. A personalização é por tokens; não há camadas livres.
6. A aprovação visual humana é o próximo gate após o QA do lote A.
