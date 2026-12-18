# Revisão integrada do AgendAI · 17/12/2026

> A [verificação posterior](./verificacao-publicacao-2026-12-17.md) registra a correção autorizada em produção e atualiza os riscos abaixo.

**Parecer** — Validar em homologação antes do deploy. O maior risco observado foi a diferença entre executar o backend como superusuário e com uma conta sujeita a RLS. O teste de caixa passou no primeiro cenário e revelou falhas no segundo. Os testes locais passaram após as correções. O banco de produção, os serviços reais de pagamento, a Notaas e o WhatsApp ficaram fora dos ensaios.

## Alcance e evidências

- Frontend Vite em `agendai` com 38 diretórios em `src/features`. Backend Fastify em `agendai-back-end` com 68 diretórios em `src/modules`, 201 modelos Prisma e 159 migrações após as mudanças. O projeto Next.js é separado.
- Usei as rotinas de orientação, revisão de arquitetura e verificação do Godmode. Consultei e atualizei os grafos locais do Graphify. O mapa do frontend tem 6.952 nós e 15.025 relações. O do backend tem 15.331 nós e 38.359 relações. São instantâneos da análise. O extrator não tinha `tree_sitter_sql`. A revisão de SQL usou as migrações e o catálogo do PostgreSQL 17 real.
- O verificador cruzou 601 chamadas com 795 rotas HTTP por método e caminho. Ele não compara permissões nem o conteúdo das respostas. A análise estática teve alcance de projeto. Os testes de comportamento foram direcionados, sem percorrer todas as telas ou executar toda a CI.
- O PostgreSQL foi criado vazio em loopback. Redis 7 local no WSL para o BullMQ. Dois perfis de banco, com e sem privilégio de ignorar RLS. Notaas simulada no teste de integração. Nenhum envio a clientes.

## Achados tratados

| Prioridade | Área e evidência | Mudança e verificação |
|---|---|---|
| Crítica | `src/libs/prismaExtensions.ts` descartava opções da transação. Administração e assinaturas solicitavam isolamento serializável. | O adaptador preserva isolamento, espera e timeout. Um teste consulta o nível efetivo e o salão dentro da mesma conexão. |
| Crítica | Cinco blocos de escrita usavam a forma de array que a extensão não mantinha na mesma transação. | Adicionais, campanhas, leads e limpeza de tráfego usam o cliente da transação. Uma inserção duplicada força erro e comprova que os vínculos anteriores sobrevivem. |
| Crítica | 53 das 140 tabelas com coluna de salão não tinham RLS no esquema de partida. | Ativei RLS e FORCE em 48 tabelas de salão obrigatório, incluindo `fiscal_tasks`. Removi acesso público direto nessas tabelas. Restam cinco casos com salão opcional. A política depende do contexto do backend. |
| Crítica | 41 políticas convertiam texto vazio diretamente em UUID. Uma consulta de caixa falhou com a conta restrita. | A migração troca somente o cast por uma expressão com `NULLIF`, mantendo as regras de cada tabela. A conexão de conferência do caixa agora define o salão na transação. Os dois testes continuam exigindo exatamente uma venda por item. |
| Crítica | A fila de pagamentos podia processar uma venda de homologação depois da troca para produção. | O gatilho registra CNPJ, projeto e ambiente no pagamento. A criação da nota compara esse registro com a configuração atual. Mudança de ambiente bloqueada em teste. Pagamentos antigos sem vínculo exigem conferência. |
| Alta | A API fiscal aceitava o papel administrativo sem revalidar a conta em todas as rotas. | O middleware comum verifica conta ativa e permissões atuais. Leitura requer acesso financeiro e escrita exige acesso integral. O painel desativa o provisionamento para leitura. |
| Alta | O módulo fiscal legado fabricava um protocolo local, inclusive em produção. | Configuração, emissão e cancelamento de produção no legado retornam 409. Simulações novas usam prefixo `SIM-`. O fluxo integrado fica em `/api/invoices`. Consultas históricas foram mantidas. |
| Alta | Repetir a chave de emissão com valores diferentes podia devolver a nota errada. | Notas novas armazenam um resumo SHA-256 do pedido. Repetição idêntica devolve a nota original. Alteração com a mesma chave retorna 409, inclusive na colisão de inserções. Registros antigos sem resumo mantêm compatibilidade. |
| Alta | Competência automática era calculada com deslocamento fixo de três horas. | O worker usa o fuso do salão na conclusão. O limite de data futura da API continua seguindo Brasília. |
| Alta | Falha do Redis permitia processar mensagens da mesma conversa sem exclusão mútua e o log continha o telefone. | O worker interrompe a execução para o BullMQ reagendar e não registra a chave da conversa. Os testes cobrem bloqueio ocupado, indisponibilidade e liberação. |
| Alta | O monitor usava `/api/health`, que retornava 404. O diagnóstico de prontidão revelava erros do driver. | `/ready` e `/api/health` compartilham verificação e cache de 2,5 s por aplicação. Respondem 503 em falha de PostgreSQL ou Redis. O teste confirma uma única consulta em requisições simultâneas. |
| Alta | Frontend fiscal recuperado do histórico local após a perda da alteração na entrega anterior. | Integrei configuração por serviço, automação, certificado, competência, XML de cancelamento, exportação contábil, saúde e provisionamento administrativo às telas vigentes. Preservei a lista, os detalhes, o preenchimento inicial e o tempo real. |
| Alta | A máscara fiscal removia letras do documento e a interface aceitava exemplos de códigos recusados pelo backend. | Validação de dígitos do CNPJ alfanumérico, máscara de listagem, código nacional e municipal alinhados. Testes com documento válido e dígito incorreto. |
| Média | Respostas atrasadas sobrescreviam filtros da lista. A troca de salão podia manter estado anterior. | Apenas a requisição mais recente altera a listagem. O painel é remontado ao trocar de salão. Corrigi dependências de navegação por permissões e assinatura. |
| Média | Leitura repetida da configuração fiscal na sincronização, paginação sem desempate e filtros de salão sem índice. | Listagem e detalhe reutilizam a configuração. Ordenação por data e ID. Índices para usuários e serviços por salão, tarefas por salão/data e notas por salão/agendamento. Sem estimar ganho de latência sem carga representativa. |
| Média | Contrato da agenda desatualizado. | Cinco referências passaram a incluir somente o campo adicional `responsibleName: null`. A repetição sem atualizar referências passou. |
| Média | Arquivos locais do OpenCode tinham sido publicados no Git. | Removidos do índice local e ignorados, mantendo os arquivos locais. O histórico permanece. Busca por padrões de URL com senha, JWT, chave privada e credenciais explícitas não encontrou ocorrências no log. Essa busca é parcial. Certificados PFX e P12 ficaram fora de Git e Docker. |

## Revisão da delegação

O OpenCode com Muse Ember 1.1 trabalhou em duas tarefas pequenas e separadas.

1. Em `useInvoicesRealtime`, revisou encerramento, reabertura, eventos atrasados e reconexão com espera progressiva. Conferi o ciclo de vida e executei os oito testes do hook na suíte do frontend.
2. Em `scripts/whatsapp-sandbox.html`, tratou bloqueio de controles, timeout e falha de conexão. Corrigi a recomendação de recarregar para restaurar o histórico, pois o navegador só o mantém em memória. Reforcei a validação de mensagens e do total de reservas. Exercitei o HTML em JSDOM com o servidor local real, os dois bots, dois envios simultâneos e uma falha de rede. Os dados dos bots eram fictícios.

## Riscos e próximos passos

| Ordem | Responsável e risco remanescente | Critério de conclusão |
|---|---|---|
| 1 | Operação e banco. O contexto vazio ainda representa acesso global em várias políticas. Superusuários e papéis com BYPASSRLS ignoram a proteção. | Conferir o papel real da aplicação, privilégios herdados e políticas adicionais no ambiente de destino. Testar usuário comum, dono de organização, administrador e workers em homologação. |
| 2 | Banco. `audit_logs`, `tickets`, `tasks`, `user_sessions` e `push_subscriptions` aceitam salão nulo. `post_tags` tem RLS sem FORCE. | Definir regras por proprietário, organização e acesso global para cada caso. Validar login, suporte e notificações antes de ativar restrições adicionais. |
| 3 | Fiscal. Tarefas `paid` anteriores à migração não possuem emissor congelado. Tarefas de salões removidos podem estar órfãs. | Conferir pendências antes da migração. Comparar com o provedor antes de reemitir. Se houver órfãs, revisar e validar a FK posteriormente. Não preencher o emissor antigo com o ambiente atual por suposição. |
| 4 | Operação. O worker tenta as mensagens dos bots três vezes. Uma indisponibilidade prolongada pode esgotar as tentativas. O limite global de concorrência é por processo. | Alertar sobre falhas definitivas e idade da fila, testar recuperação e medir a soma dos processos. Monitorar workers e agendador em `/internal/health`. A prontidão pública não mede execução de jobs. |
| 5 | Banco. 110 relações FK sem índice completo, válido, não parcial e com essas colunas no início. O número sozinho não justifica criar 110 índices. | Cruzar com consultas reais e volume. Priorizar `queue.serviceId`, `services.categoryId` e `barbershops.organizationId` se o plano e a frequência justificarem. Comparar leituras, escrita e espaço antes e depois. |
| 6 | Relatórios. A tela contábil carrega até dez páginas de cem notas e recalcula totais por página no servidor. A listagem ainda pode carregar XML desnecessário. | Adotar projeção leve, resumo por mês e paginação de consulta. Medir memória e tempo com mil notas e comparar com o ZIP. |
| 7 | Backend. A verificação de dependências encontrou 111 avisos, sendo 79 usos diretos de Prisma em casos de uso, 30 em controladores e dois ciclos. | Extrair aos poucos as consultas para repositórios e separar inicialização em `outreachQueue ↔ outreachWorker` e `prismaClient ↔ prismaExtensions`. Garantir rollback e consumo de filas em cada etapa. |
| 8 | Frontend. 16 avisos de ESLint nos arquivos verificados, incluindo complexidade e efeitos React. Os pacotes de entrada e painel têm cerca de 504 e 475 kB sem compressão. | Separar carregamento de dados e formulários. Medir navegação em celular e revisar os avisos de `act`, chaves repetidas de fixtures e navegação do JSDOM. |
| 9 | Cobertura. A varredura anterior às mudanças achou 23 diretórios de módulos sem arquivo local `.spec.ts` e 14 de funcionalidades sem `.test.*`. Pode haver testes em outros diretórios. | Priorizar carteira, depósitos, integrações, espera e fidelidade por impacto. Medir cobertura por fluxo. Foi acrescentado teste ao fiscal legado. |
| 10 | Infraestrutura. Capacidade do Render ainda não medida. O tamanho do bundle não determina o RSS. | Em homologação, medir RSS, CPU, pool, latência p95 e fila com tráfego de agenda, importação, exportação e envio fiscal simultâneos. Confirmar limites de CPU e memória antes de dimensionar concorrência. |

## Validação e publicação

| Verificação | Resultado local |
|---|---|
| Frontend | 88 testes em 14 arquivos. Build Vite e PWA, tipos, contrato, arquitetura e documentação passaram. |
| Backend geral | 843 testes em 93 arquivos de autenticação, pagamentos, assinaturas, agenda, fila, adicionais, tráfego, campanhas e administração. |
| Bots, fila e monitoramento | 315 testes em 36 arquivos. Parte da suíte de fila também consta no grupo anterior. |
| Fiscal, legado e permissões | 186 testes em 11 arquivos, incluindo integração com Redis, BullMQ e Notaas simulada. |
| Agenda, caixa, adicionais e transações | 26 testes em quatro arquivos com a conta restrita. |
| Banco | 159 migrações aplicadas a partir de banco vazio. 135 de 140 tabelas com coluna de salão têm RLS, 134 com FORCE. Nenhum índice inválido. Teste SQL com dois salões e papel sem BYPASSRLS. |

Os números dos grupos não devem ser somados como testes únicos. Para repetir a prova SQL em uma base descartável, usar `psql -v ON_ERROR_STOP=1 -f scripts/check-tenant-isolation.sql` com permissão de criação de papel. O script encerra a transação com rollback.

Antes do deploy, conferir backup e restauração, tarefas antigas e permissões em uma cópia representativa. Aplicar as seis migrações em homologação com conexão direta que suporte `CREATE INDEX CONCURRENTLY`. Conferir índices válidos, políticas, FKs e comportamento do monitor. Coordenar a troca do worker fiscal com a migração do emissor e impedir que uma versão anterior processe as pendências durante a troca. Testar emissão e cancelamento com a Notaas de homologação e um certificado de teste autorizado. Em caso de falha, pausar as emissões automáticas e reconciliar as tarefas com o provedor antes de reprocessar. Não desabilitar RLS como atalho.

Nada foi publicado ou aplicado em produção durante a revisão.
