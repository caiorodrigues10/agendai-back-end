# Capacidade do AgendAI no Render Free

**14 de dezembro de 2026 · backend `3abd7c8` · Fastify, Prisma, BullMQ.** Escopo de uma instância web para o backend, com PostgreSQL, Redis, Evolution e armazenamento de objetos externos. A configuração efetiva do painel e o volume de acessos ainda precisam ser medidos.

## Decisão de lançamento

**Usar o Free para homologar a API e o fluxo de reserva. Adiar a operação pública com garantia de lembretes, bot e pagamentos até validar a execução contínua das tarefas.** Há dois problemas independentes. Reduzir CPU e memória melhora o atendimento enquanto o processo está ativo. As tarefas agendadas também precisam de um executor disponível na hora certa.

| Pergunta | Resposta curta |
| --- | --- |
| O que corrigir primeiro para o cliente? | A consulta de horários. No teste com cinco bloqueios, o código atual criou 660 formatadores de fuso. A simulação reutilizou um único formatador. |
| Onde buscar folga de memória? | A API montada usou 264,5 MiB de RSS na mediana local. Adiar bibliotecas pesadas e controlar uploads são as primeiras medidas a testar. |
| O que pode falhar mesmo sem tráfego? | O agendador pode perder uma execução e consumidores podem encerrar por ociosidade. A API pode continuar respondendo em `/ready`. |
| Quantos clientes cabem? | Ainda não há medição no Render. O ensaio ao fim do documento define como chegar a uma estimativa sem expor dados reais. |

### Limites do plano

| Restrição verificada | Consequência para o AgendAI |
| --- | --- |
| [O plano web Free oferece 0,1 CPU e 512 MB de RAM](https://render.com/docs/compute-plans). A opção web de 0,5 CPU também tem 512 MB. | Cálculos síncronos competem com o atendimento HTTP. O primeiro aumento de CPU mantém o mesmo limite de memória. |
| O [Render suspende o serviço após 15 minutos sem tráfego de entrada](https://render.com/docs/free). A retomada pode levar cerca de um minuto. | Um cliente ou webhook pode pegar a partida a frio. Mensagens em Redis sozinhas não acordam o serviço web. Um cron em memória pode perder a hora. |
| [Disco efêmero e 750 horas gratuitas por mês por workspace](https://render.com/docs/free). | Um reinício, deploy ou suspensão pode apagar arquivos temporários. Se a Evolution também for Free no mesmo workspace, as horas são compartilhadas mesmo em serviços separados. |
| [O plano Free não inclui Background Worker](https://render.com/docs/compute-plans). O próprio [Render desaconselha produção no Free](https://render.com/docs/free). | Um único serviço gratuito não fornece a topologia do [manual operacional](../MVP_PUBLIC_OPERATIONS.md#topologia-de-processos). Verificar também a condição de lançamento sobre a Asaas já registrada no manual. Esta análise não verificou se foi atendida. |

### Caminho de menor custo

1. **Agora, no Free.** Homologar perfil, fila, consulta de horários e confirmação de reserva com dados de teste. Medir a primeira requisição depois de uma suspensão real. Tratar notificações, pagamentos, expirações, exportações e bot como fluxos ainda sem garantia de prazo. Não depender de pings para sustentar o processamento.
2. **Antes de receber clientes.** Corrigir os papéis das filas, recuperar tarefas vencidas e tirar arquivos de trabalho do disco local. Com o código atual, planejar API sempre disponível, um consumidor de filas e um agendador como no manual. Validar o orçamento de cada processo separadamente.
3. **Se três serviços excederem o orçamento.** Avaliar, depois das correções, dois processos sempre ativos, um para HTTP e outro para filas e cron juntos. O segundo papel exigiria implementação, ajuste do entrypoint, limites de concorrência e teste de disputa com os horários críticos. Aumentar apenas o plano da API deixa as rotinas agendadas sem executor quando `PROCESS_ROLE=api`.

## Mapa de execução

| Componente | O que consome recursos | Onde verificar |
| --- | --- | --- |
| API | HTTP, autenticação, WebSocket, uploads, webhooks e auditoria de mutações. O tratamento global de erros também tenta gravar no banco. | [app.ts](../../src/shared/infra/http/app.ts#L104) |
| PostgreSQL externo | Pool por processo. Cada operação isolada de modelo passa pela transação que define o contexto da barbearia com `set_config`. A latência entre serviços se acumula nas leituras em série. | [Cliente](../../src/libs/prismaClient.ts#L20) e [extensão RLS](../../src/libs/prismaExtensions.ts#L72) |
| Redis externo | Limite de requisições, autenticação, filas, publicação de eventos, travas e sinais de atividade. A conexão da API e a das filas têm políticas diferentes. | [Conexões](../../src/shared/infra/queue/redisConnection.ts#L40) e [tempo real](../../src/shared/services/realtimeService.ts#L220) |
| Worker | E-mail, WhatsApp, bot do dono, IA, campanhas, importação e exportação. Em modo ativo a V2 adiciona consumidor e leitura periódica de notificações pendentes. | [Inicialização](../../src/shared/infra/http/server.ts#L230) e [dispatcher](../../src/shared/infra/queue/notificationDispatcher.ts#L19) |
| Scheduler | Lembretes, sinais, estornos, fila de espera, cobranças, limpeza, relatórios e outras rotinas. Há travas distribuídas e registro de execução. | [Registro de tarefas](../../src/shared/infra/http/server.ts#L310) e [trava](../../src/shared/infra/redis/cronLock.ts#L72) |

O [Compose de produção](../../docker-compose.prod.yml) descreve três processos Node, banco e Redis. Ele serve de referência de arquitetura. O ambiente informado tem apenas um serviço web. A configuração desse serviço deve ser conferida no painel.

## O que foi medido localmente

### Memória antes do tráfego

| Ponto da medição | Memória residente do processo (RSS) | Heap JS usado |
| --- | ---: | ---: |
| Node antes de importar a aplicação | 35,7 MiB | 3,7 MiB |
| Módulos importados, antes da seleção de papel, 5 amostras | 243,2–245,8 MiB | 141,3–141,4 MiB |
| API após `buildApp()`, 3 amostras, mediana | **264,5 MiB** | 151,2 MiB |
| Simulação com dois grupos de dependências omitidos, 3 amostras, mediana | **205,0 MiB** | 108,6 MiB |

A diferença de **59,5 MiB** indica quais importações investigar primeiro. O experimento substituiu módulos por objetos vazios apenas na cópia de medição. Essa cópia é incompleta e não serve para deploy. O ganho real ao adiar importações depende de quais funcionalidades forem usadas e de quais integrações estiverem ligadas.

- O [servidor](../../src/shared/infra/http/server.ts#L1) importa o aplicativo, os consumidores e os agendadores antes de decidir o papel. O grafo do esbuild alcançou 1.108 arquivos internos por caminhos estáticos. O processo já carregava 3.171 módulos no cache CommonJS.
- Primeiro grupo omitido no experimento — ExcelJS, PDFKit, Tesseract.js, Sharp e Google Cloud Storage. Carregar os módulos caros no primeiro uso e testar também o primeiro upload. Desligar OCR por variável ainda deixa o pacote entre as importações atuais.
- Segundo grupo — Sentry e OpenTelemetry. Carregar os SDKs conforme a configuração, preservando a [ordem do bootstrap](../../src/shared/utils/telemetryBootstrap.ts) antes de Fastify, Redis e PostgreSQL. Manter monitoramento de falhas e saneamento dos eventos.
- Separar os pontos de entrada por papel. Avaliar o [Dockerfile](../../Dockerfile) e o [tsup](../../tsup.config.ts) em outra etapa. Hoje a imagem copia dependências de desenvolvimento, mapas de código e dados de OCR. Reduzir o tamanho da imagem ajuda na entrega. Medir RSS em separado e preservar o Prisma CLI das migrations e os arquivos usados pelos workers.

**Método e limite.** Windows x64, Node 22.23.2, esbuild 0.27.2, entrada `server.ts` compilada isoladamente em CommonJS ES2022 com pacotes externos. Em cópia temporária, a chamada final de `start()` foi substituída pela exposição de `buildApp`. Cada amostra usou novo processo, coleta de lixo explícita e `process.memoryUsage()`. Ambiente sintético com `NODE_ENV=production`, `VITEST=1`, posts e telemetria desligados, rede bloqueada. Sem escuta HTTP, Redis, banco, workers ativos ou tráfego real. As amostras de importação incluíram três processos API, um worker e um scheduler. A medição não representa o pico do contêiner Linux nem permite estimar usuários simultâneos.

### CPU na busca de horários

O cálculo em [appointmentQueries.ts](../../src/modules/appointments/useCases/appointmentQueries.ts#L138) converte o mesmo bloqueio duas vezes por comparação. Cada conversão formata três datas. Com vários horários e profissionais, essas repetições ocupam a mesma thread que atende o restante da API.

| Bloqueios globais | Horários livres iguais nas duas versões | Construções de `Intl.DateTimeFormat` atual → simulação | Mediana atual → simulação |
| ---: | ---: | ---: | ---: |
| 0 | 18 | 0 → 0 | 0,026 → 0,026 ms |
| 2 | 16 | 246 → 1 | 55,432 → 0,259 ms |
| 5 | 13 | 660 → 1 | 107,582 → 0,275 ms |

**Método.** Trecho puro de `timeToMinutes` até `return result`, sem HTTP nem SQL. Dia futuro das 9h às 18h em São Paulo, três profissionais, serviço de 30 minutos, sem agendamentos, bloqueios globais de meia hora a partir das 9h em horas sucessivas. Cinco aquecimentos e 31 amostras intercaladas por versão e cenário. A simulação criou um formatador quando havia bloqueios e pré-calculou cada intervalo uma vez. A igualdade das listas foi verificada nos três cenários. Os tempos medem somente esse trecho na máquina local. A mudança ainda precisa de testes de fuso, virada de dia, profissional específico e conflitos simultâneos.

## Ordem de execução proposta

| Ordem | Mudança | Como comprovar |
| --- | --- | --- |
| P0 · 1 | Garantir o consumo das filas, a recuperação de tarefas e a persistência dos arquivos. | Mensagem atrasada, job pendente e arquivo sobrevivem ao reinício. Zero envio ou cobrança duplicada. |
| P0 · 2 | Reaproveitar consultas e pré-calcular bloqueios em `GET /api/appointments/slots`. | Mesma resposta, até sete operações de modelo no caminho de referência e melhoria do p95 da rota. |
| P0 · 3 | Conter picos de fotos e planilhas. Adiar bibliotecas que o processo não usa. | Medir pico com duas solicitações grandes concorrentes, primeiro uso e memória após o término. |
| P1 · 4 | Reduzir atualizações completas de agenda e fila. | Comparar consultas e bytes por atualização de uma tela. |
| P1 · 5 | Reduzir varreduras e consultas repetidas do agendador. | Medir consultas por salão, duração do ciclo e atraso da tarefa mais antiga. |
| P2 · 6 | Validar índices, retenção e tamanho da imagem Docker. | Comparar plano de execução, custo de escrita, crescimento de tabelas e tempo de deploy. |

### P0 · Processos, bot e recuperação

- A [seleção de papéis](../../src/shared/config/processRole.ts) permite `all` em Node direto e usa esse padrão na ausência da variável. O [entrypoint Docker](../../docker-entrypoint.sh#L4) aceita só `api`, `worker` e `scheduler`, com padrão `api`. O manual exclui `all` em produção. Definir explicitamente o papel e conferir a linha de inicialização. Só `api` não registra os crons nem inicia o dispatcher V2.
- Oito produtores chamam funções `ensure…Worker` ao enfileirar, inclusive em caminhos da API. Exemplos em [WhatsApp](../../src/shared/infra/queue/whatsappQueue.ts#L123), [IA](../../src/shared/infra/queue/whatsappAiQueue.ts#L73), [importação](../../src/shared/infra/queue/dataImportQueue.ts#L67) e [exportação](../../src/shared/infra/queue/dataExportQueue.ts#L69). O [webhook de IA](../../src/modules/whatsappAi/whatsappAiController.ts#L163) ainda pode processar a mensagem na requisição se o enfileiramento falhar. Monitorar a duração e a duplicidade nessa contingência.
- Seis dos sete consumidores iniciais podem encerrar após 60 s ociosos. O consumidor de [difusão de posts](../../src/shared/infra/queue/postBroadcastWorker.ts#L99) depende do início sob demanda. **Primeiro** garantir um consumidor persistente por fila habilitada e retomada após reinício. **Depois** impedir que produtores da API e scheduler iniciem consumidores. Inverter essa ordem pode deixar mensagens sem processamento.
- Os sete consumidores somam 23 vagas teóricas em um worker no início, quatro filas com cinco e três com uma. V2 ativa acrescenta cinco e consulta o banco em lotes de 25 a intervalos de 0,5 a 30 s. Esses valores não representam tarefas simultâneas medidas. Hoje a concorrência é fixa no código. Torná-la configurável e testar uma tarefa pesada por vez, com limite global e espera máxima.
- [Importação](../../src/modules/dataImport/utils/tempFiles.ts#L17) e [exportação](../../src/modules/dataExport/utils/exportTempFiles.ts#L17) usam diretórios temporários locais. Guardar o objeto em armazenamento privado externo com expiração e passar apenas seu identificador. Testar o processamento por outro processo e a limpeza após cancelamento. Revisar também [o prazo de desfazer](../../src/modules/dataImport/dataImportUseCases.ts#L207), que multiplica por 60 uma vez a mais e transforma [30 dias](../../src/modules/dataImport/dataImport.constants.ts#L54) em 1.800 dias de validade lógica. A limpeza física segue regra própria.

### P0 · Horários e banco

No dia aberto, com serviço público válido e profissional disponível, contam-se dez operações Prisma no caso de uso. A [validação do modo](../../src/shared/utils/assertOperationEnabled.ts#L13) lê o salão. A [abertura](../../src/modules/barbershops/utils/getShopOpenState.ts#L19) lê salão e expediente. A [consulta de horários](../../src/modules/appointments/useCases/appointmentQueries.ts#L100) busca serviço, profissionais, salão, reservas, bloqueios, política e expediente. Quatro operações rodam em paralelo. Transações e relações podem gerar mais comandos SQL.

1. Ler o salão uma vez e o expediente uma vez, incluindo o dia anterior para jornadas que cruzam a meia-noite. Reusar os resultados durante a requisição reduz a conta de dez para sete.
2. Substituir o `upsert` de política em uma leitura pública por busca com os mesmos padrões quando ausente. Garantir que a política seja criada no fluxo apropriado.
3. Preparar intervalos de bloqueio e horários ocupados por profissional antes do laço. Preservar bloqueios gerais e a ordenação. Testar também o deslocamento fixo `-03:00` usado no aviso prévio para salões de outros fusos.
4. Preservar o isolamento RLS e a validação atômica ao confirmar. Mesmo após consultar horários, duas pessoas podem disputar a última vaga. Para o filtro sem profissional, comparar planos em homologação com `EXPLAIN (ANALYZE, BUFFERS)` antes de criar índice em salão, data e estado.

### P0 · Memória por requisição

| Operação | Risco no código | Mudança recomendada |
| --- | --- | --- |
| [Foto de referência](../../src/modules/appointments/referenceImages/services/validateReferenceImage.ts#L105) | Até 5 MiB comprimidos por imagem. O [normalizador](../../src/shared/utils/imageValidation.ts#L59) admite 100 milhões de pixels e recodifica antes do limite específico de 6.000 px por lado. | Conferir dimensões, orientação e área nos metadados antes da conversão. Limitar a concorrência antes de carregar o buffer. Manter validação final e remoção de metadados. |
| [Prévia de importação](../../src/modules/dataImport/dataImportUseCases.ts#L147) | O HTTP pode ler 10 MiB e abrir uma [planilha inteira](../../src/modules/dataImport/utils/xlsxParser.ts#L108) antes dos limites por aba. A fila de confirmação não protege a prévia. | Limitar a uma análise pesada por processo para começar, com recusa rápida quando saturado. Transferir a prévia para fila após corrigir o armazenamento. |
| [Exportações](../../src/modules/dataExport/builders/workbookBuilder.ts#L307) | PDF acumula as abas e CSV monta o conteúdo em memória. O limite final de 50 MiB não protege o pico. XLSX já usa escrita em fluxo. | Priorizar XLSX para arquivos grandes, transmitir CSV em partes e limitar linhas de PDF antes de gerar. Agregar [resumos](../../src/modules/dataExport/builders/summaryData.ts#L80) no banco. |
| [Posts](../../src/shared/infra/worker/postRenderPool.ts#L237) | Threads sob demanda, fila local sem teto explícito de itens. | Se for indispensável, testar um renderizador, limitar fila e medir a primeira renderização. Evitar disputar CPU com os horários de maior movimento. |

### P1 · Custos que crescem com o número de salões e telas

| Fluxo | Multiplicador observado no código | Próxima intervenção |
| --- | --- | --- |
| [Agenda](../../src/modules/appointments/infra/repositories/AppointmentRepository.ts#L165) | O cliente Vite em `src/contexts/scheduling/appointmentPages.ts` pode pedir dez páginas de 100 itens. Cada página executa busca e contagem, até 20 operações de modelo por atualização. Abertura e eventos do WebSocket podem gerar novas buscas. | Enviar totais por dia no calendário e detalhes só do intervalo visível. Unificar solicitações simultâneas, contar uma vez e atualizar apenas o dia alterado. |
| [Fila](../../src/modules/queue/infra/repositories/QueueRepository.ts#L70) | O cliente em `src/infra/schedulingApi.ts` pede `status=all` para atender também ao financeiro. A consulta pode trazer 500 itens com relações antes de montar a visão pública. A busca de duplicados lê todos os ativos. | Separar ativos de histórico paginado, selecionar os campos necessários e buscar candidatos a duplicidade no banco. Preservar privacidade por sessão, familiares e a chave única de identidade. |
| [Lembretes das 8h](../../src/modules/appointments/useCases/appointmentReminders.ts#L139) | Os confirmados elegíveis são carregados juntos e a fila é relida a cada agendamento para estimar espera. | Paginar com ordem estável, calcular a espera uma vez por salão por lote curto e manter a deduplicação. |
| [Atrasos](../../src/modules/appointments/useCases/notifyLate/NotifyLateAppointmentsUseCase.ts#L53) e [bot do dono](../../src/modules/whatsappOwnerBot/ownerBotPush.ts#L89) | A cada cinco minutos, o primeiro lê confirmados em uma janela de ±24 h e busca o contexto por salão. O segundo consulta fuso antes de decidir se há envio. | Projetar fuso junto dos dados do salão, filtrar preferências ativas, agrupar consultas por lote e escalonar os ciclos sem alterar os prazos. |

**Projeção com scheduler ativo por 24 h.** Sem posts e com os horários padrão, são 17 rotinas, com `5 × 288 + 96 + 2 × 24 + 9 = 1.593` disparos previstos ao dia. Com posts são mais 288. Cada execução nova concluída normalmente envolve busca, criação e atualização de `CronRun`. Verificar retenção dos concluídos e preservar a janela de deduplicação. Os [sinais de atividade](../../src/shared/infra/queue/processHeartbeat.ts#L6) dos dois papéis somam aproximadamente 11.520 gravações Redis por dia. Esses cálculos excluem as consultas de negócio, retentativas, outras filas e verificações de saúde. Não se aplicam à API isolada.

## Configuração para ensaio no Render

Opções de avaliação para uma única instância de API. Preservar as credenciais e as integrações já em uso. Estas sugestões não constituem um arquivo de ambiente completo.

| Campo | Ponto de partida | Verificação |
| --- | --- | --- |
| `NODE_ENV` e `PROCESS_ROLE` | `production` e `api` | Verificar se os serviços responsáveis por filas e rotinas existem antes de depender deles. |
| `DB_POOL_MAX` | Comparar **5** com o padrão **10** | Medir espera por conexão e p95. O número representa um teto por processo. Reservar conexões para administração, migração e demais papéis. Voltar ao padrão se a espera piorar. |
| `DATABASE_URL` e `REDIS_URL` | Serviços externos próximos da API | Medir latência e conexões de pico. As conexões separadas para fila, comandos e tempo real precisam caber na cota do Redis. |
| `OCR_IMPORT_ENABLED`, `POSTS_ENABLED`, `ENABLE_API_DOCS` | `off`, `false`, `false` se opcionais | As duas primeiras escolhas removem funcionalidades. Alinhar com o frontend. Se posts forem necessários, testar `POST_RENDER_WORKERS=1`. |
| `NOTIFICATION_V2_MODE` | Preservar o modo vigente | A modalidade `active` depende de worker e dispatcher. Validar pendências antes de qualquer transição. |
| Health Check Path | `/ready` | [Prontidão](../../src/shared/infra/http/health.ts#L75) consulta PostgreSQL e Redis em paralelo, prazo de 3 s, cache de 2,5 s, retorna 503 se falhar. `/live` verifica só o processo. `/health` pode devolver 200 degradado. `/api/health` não está registrado. |

Em Docker, respeitar o entrypoint e deixar migrations a cargo de uma única API. Em Node direto, [`npm run start:prod`](../../package.json#L10) executa migrations antes de iniciar e `npm start` inicia apenas a aplicação. Evitar duplicar migrations em cada processo. Não alterar limites de heap por tentativa sem medir também buffers, bibliotecas nativas e consumo total no Render.

## Ensaio antes da liberação

Usar ambiente isolado com dados sintéticos, PostgreSQL e Redis dedicados, provedores de pagamento em sandbox e mensagens simuladas. O [fixture existente](../../scripts/seed-perf-fixture.ts) cobre a fila pública. Complementar com serviços, profissionais, bloqueios, histórico e dois salões para validar isolamento.

1. **Partida e repouso.** Medir o tempo até `/ready`, primeira consulta e primeira reserva após suspensão, depois 10 minutos de repouso acordado. Separar partida a frio dos percentis da API quente.
2. **Carga gradual.** Repetir com 1, 3, 5 e 10 sessões simultâneas por cinco minutos por etapa, interrompendo na primeira saturação. Misturar 60% de buscas de horários, 20% de leituras da fila, 15% de agenda autenticada e 5% de reservas sintéticas. Comparar com e sem bloqueios, pool 10 e 5, uma alteração por rodada.
3. **Picos e consistência.** Concorrer pela última vaga, enviar duas fotos grandes durante consultas, testar primeira planilha e relatório. Exigir uma única reserva, isolamento entre salões e resposta controlada a excesso de trabalho. Testar login em rajada separadamente, mantendo o custo da senha.
4. **Recuperação.** Aguardar 90 s sem jobs, enfileirar um imediato e um atrasado, interromper o consumidor, simular queda breve do Redis e reiniciar. Conferir retomada, tempo de espera e ausência de duplicatas. Simular também uma janela de cron perdida. Verificar o [painel de notificações](../../src/modules/notifications/services/notificationOperationsService.ts#L23) e cada fila legada. Heartbeat sozinho não comprova consumo.
5. **Estabilidade.** Manter a última carga estável por 30 minutos com tarefas de fundo. Registrar memória do contêiner, RSS, heap, memória externa, CPU, atraso do event loop, p50/p95/p99 por rota, erros 5xx, respostas 429, conexões em espera, latência do Redis e idade do job mais antigo.

**Metas iniciais propostas para API quente**, sujeitas a validação no plano real. Buscar memória sustentada abaixo de 70% do limite e picos abaixo de 85%, CPU média abaixo de 70% da cota, p95 de horários abaixo de 500 ms e de reserva abaixo de 1 s, menos de 1% de 5xx. Observar 429 separadamente para não confundir rejeição com capacidade. Reprovar em caso de reinício por memória, perda de tarefa, reserva duplicada, vazamento entre salões ou fila crescente sem recuperação.

Manter os [alertas operacionais existentes](../MVP_PUBLIC_OPERATIONS.md#alertas-mínimos). Reverter a última intervenção se houver regressão em relação ao mesmo ensaio de referência. A capacidade publicada deve usar o último patamar estável reproduzido no Render, junto do perfil de tráfego e das funcionalidades ativas.
