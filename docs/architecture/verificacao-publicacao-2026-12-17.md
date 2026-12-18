# Verificação de publicação em 17/12/2026

Esta página atualiza os riscos da [revisão integrada](./revisao-integrada-2026-12-17.md). A única intervenção em produção foi a reparação autorizada da migração 20261213120000_add_log_cleanup_indexes. Nenhum deploy, reinício ou troca de credenciais foi iniciado.

## Estado do AgendAI-BD

- O histórico anterior bloqueava o Prisma com P3009. Dos sete índices da migração, seis já existiam. Foi criado apenas `public.daily_weather_logs_date_idx` por criação concorrente, sobre a coluna date. Foram conferidos método B-tree, tabela, ordem das colunas, validade e prontidão dos sete. O comando Prisma migrate resolve registrou a aplicação. A tentativa antiga ficou marcada como revertida. A nova consulta encontrou zero falhas abertas.
- A última consulta encontrou 143 migrações concluídas. Há 160 diretórios locais, dos quais 18 pendentes. O registro remoto `20261214120000_add_log_cleanup_indexes` não tem pasta correspondente. A primeira pendência é `20261214120000_add_appointment_responsible_name`. A coluna ainda não existe no destino. A inspeção estática simples de criações e adições de colunas não detectou colisões óbvias. Ela não valida DDL dinâmico, integridade dos dados ou tempo de bloqueio.
- Seis somas SHA-256 divergem mesmo considerando finais de linha LF e CRLF. Conferir os artefatos efetivamente publicados e comparar o esquema em uma cópia antes do deploy. Evitar editar registros de histórico para ignorar diferenças.

```text
20260826150000_add_rls_policies
20260902220000_shop_manual_status
20260903010000_products_inventory_retail
20260911000005_add_remaining_modules
20260912000001_add_gift_cards_resources_profit_organizations
20261115120000_site_traffic_tracking
```

## Permissões e fiscal

A conexão verificada no AgendAI-BD tem BYPASSRLS, CREATEDB e CREATEROLE, é proprietária de tabelas e pode criar objetos. Não é superusuária. A consulta de catálogo não encontrou LOGIN sem superusuário nem BYPASSRLS com INSERT em appointments e SELECT em users simultaneamente. O conector do Render não expôs o valor de DATABASE_URL. Não foi possível vincular de maneira conclusiva a sessão auditada ao processo da API.

As tabelas fiscal_tasks e tax_invoices ainda não existiam no destino. nfe_records tinha zero linhas. Portanto não havia tarefas legadas nessas tabelas para reprocessar. Esta leitura não cobre o painel do provedor ou outras filas externas.

Para verificar o serviço, executar no ambiente com a DATABASE_URL efetiva da API e repetir nos workers que tenham credencial própria. O script usa uma transação somente para leitura e encerra com rollback. Não carrega arquivos de ambiente, não usa DIRECT_URL e exige TLS com certificado confiável fora de localhost. Se necessário fornecer a CA do banco via NODE_EXTRA_CA_CERTS.

```sh
node scripts/production-preflight.cjs
```

O código 0 indica que os critérios mínimos verificados passaram. O código 1 indica erro na verificação e 2 indica risco ou esquema ainda incompleto. Antes das migrações fiscais, a ausência dessas tabelas também resulta em 2. O script sinaliza tarefas pendentes com mais de 24 horas, sem salão ou do tipo paid sem dados básicos de emissor. Reconciliar com o provedor antes de qualquer reenvio. O teste de acesso básico não cobre todos os privilégios necessários por módulo.

Separar a credencial de migração da conta de serviço. Em homologação, validar um LOGIN sem privilégios administrativos, sem propriedade das tabelas ou capacidade de assumir papéis privilegiados, com uso do schema e permissões de DML e sequências requeridas pela aplicação. Repetir os fluxos de login, sessões, troca de salão, suporte, auditoria e push. Confirmar quais credenciais a inicialização usa para migrar antes de restringir a API. Não houve alteração de permissões em produção.

## Isolamento e índices

A migração local 20261227120000_optional_tenant_rls aplica RLS e FORCE a audit_logs, tickets, tasks, user_sessions e push_subscriptions. O escopo por salão só vê registros da própria unidade. Sessões e assinaturas sem salão aceitam o usuário identificado. O acesso global nessas cinco tabelas exige contexto inicializado explicitamente pelo backend. Uma auditoria sem salão inserida em contexto de unidade recebe o salão da transação. A troca de dispositivo limita a remoção a endpoint e ambas as chaves em uma única transação.

No PostgreSQL descartável, 140 das 140 tabelas com barbershopId têm RLS e 139 têm FORCE. A exceção preexistente é post_tags. O script `scripts/check-tenant-isolation.sql` exercita um papel sem BYPASSRLS, dois salões, registros pessoais, contexto residual e tentativa de alteração de salão, com rollback. Executar somente em uma base descartável com permissão de criação de papel. O marcador de contexto reduz risco de reutilização de conexão. As políticas dependem da integridade da aplicação que controla os parâmetros de sessão.

O [inventário das 110 FKs](./indices-fk-2026-12-17.md) detalha 5 candidatas a medição, 26 exclusões em cascata, 64 SET NULL e 15 casos para acompanhar conforme o volume. Na produção, EXPLAIN simples sem ANALYZE, com UUID sintético e projeção constante, indicou Index Only Scan para reservas e prontuários, Bitmap Heap Scan para membros de organização e Seq Scan para agendamentos e indicações. Testar planos das consultas reais em uma cópia com volume representativo. Nenhum desses índices adicionais foi criado.

## Render

Medições do backend no workspace confirmado, em 14/12/2026 entre 02h42 e 08h05 UTC. Cada série principal contém 322 amostras a intervalos de um minuto. A cota observada é 0,15 CPU e 512 MiB.

| Métrica | Média | P95 | Pico |
|---|---:|---:|---:|
| CPU em % da cota | 0,35 | 0,53 | 56,36 |
| Memória em MiB | 250,9 | 263,53 | 302,6 |

A janela mais recente tinha amostras insuficientes. As séries são anteriores à correção e não há contagem de tráfego representativa para projetar capacidade. Os três últimos deploys consultados estavam em update_failed. Os últimos logs de aplicação disponíveis terminavam às 08h08 UTC em 17/12, antes da resolução. Confirmar uma inicialização saudável e repetir a medição sob carga após publicação autorizada.

## Alterações e verificações locais

- Os dois bots usam uma espera progressiva de até oito tentativas somente quando não conseguiram adquirir a trava da conversa. Erros de resultado incerto param após três. O reprocessamento manual preserva o ID e reinicia os contadores. A retenção de falhas é de 24 horas. Conferir o efeito no provedor antes de repetir resultados ambíguos. O teste com BullMQ e Redis descartáveis acelerou os intervalos e validou recuperação na quinta tentativa, limite de três e repetição manual. Nenhuma mensagem real foi enviada.
- As consultas foram movidas para a camada de persistência. A extensão RLS recebe o cliente por injeção, e o contrato da fila de campanhas é compartilhado. A checagem de arquitetura passou sem afrouxar regras. Passaram também os testes de transação e a seleção de 32 integrações contra PostgreSQL e Redis locais. Na seleção ampliada de 367 arquivos houve 3.663 testes aprovados no Windows, dois ignorados e uma falha de modo POSIX em arquivo temporário de OCR. A mesma suíte de OCR com os arquivos do projeto em Linux, Node 22 e Vitest 4.1.11 passou nos oito testes, incluindo o modo 0600. A falha no Windows permanece reproduzível.
- O painel da equipe e os fluxos de configuração fiscal, emissão, detalhe, contabilidade e listagem foram separados em componentes e hooks. A troca de salão encerra a consulta anterior e reinicializa o estado fiscal. A seleção do frontend passou em 89 testes. ESLint com limite zero passou nos arquivos modificados e novos. O projeto inteiro ainda registra 319 avisos fora desse conjunto. O build do Vite alerta sobre pacotes grandes. Medir a navegação no celular em uma próxima rodada.
