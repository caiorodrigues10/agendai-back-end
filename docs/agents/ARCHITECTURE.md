# Arquitetura backend — Clean Architecture e SOLID

## Fluxo de execução vs direção das dependências

**Execução:**

`Rota/middleware → Controller → UseCase → Repository/Provider (infra)`

**Dependências (direção correta):**

- Regras de negócio (`useCases`) dependem de **contratos** (`IRepository`, providers).
- Infraestrutura **implementa** esses contratos.
- O container (`shared/container`) **compõe** as ligações.

UseCases **não** devem importar SDKs externos diretamente quando já existe provider/serviço injetável. Acessos diretos a `prisma` em controllers/use cases existentes são **desvios** a avaliar ao alterar o domínio — não proliferar.

## Responsabilidades

| Camada | Faz | Não faz |
|---|---|---|
| Rota | Contrato HTTP, `preHandler`, Zod | Regra financeira |
| Controller | Traduz HTTP ↔ UseCase | Persistência |
| UseCase | Regra + coordenação + transação | Detalhes de SQL/SDK |
| Repository | Persistência/consultas | Política de assinatura |
| Provider | Integração externa | Orquestração de domínio |
| Container | Wiring | Lógica de negócio |

## Transações

Fechamento de venda, estoque, fiado, comissão e estornos exigem **atomicidade**. Separar em vários repositories **sem** `prisma.$transaction` (ou unidade de trabalho equivalente) pode quebrar invariantes. Preferir coordenar a transação no UseCase/serviço de domínio.

## SOLID (exemplos locais)

| Princípio | Exemplo |
|---|---|
| SRP | Webhook de pagamento ≠ cálculo de estoque |
| OCP | Novos providers de pagamento atrás do mesmo fluxo de subscribe/webhook |
| LSP | `Mock*Repository` preserva contrato do repositório |
| ISP | Interfaces por domínio, não “god repository” |
| DIP | `SubscribeUseCase` recebe serviços via `@inject`, não instancia SDK no construtor ad hoc |

Sem metas arbitrárias de linhas/cobertura universal. Refatoração incremental com testes de comportamento.

## Dependências compartilhadas

Os módulos consumidores acessam `enqueueWhatsApp` e `enqueueEmail` por `shared/infra/queue`. Filas especializadas, como a do assistente e as de importação, têm entradas próprias. A inicialização e o encerramento de workers pelo servidor ficam em `shared/infra/queue/workers`. Cada adaptador preserva o início sob demanda quando necessário. Assim, importar o envio de e-mail não carrega o assistente de WhatsApp.

O importador usa `modules/dataImport/utils/sheetHeaders` como fonte de normalização para a matriz de planilha e para o parser CSV. Os consumidores anteriores de `normalizeHeaders` podem manter o import de `csvParser`.

`npm run architecture:check` verifica os pontos de entrada da fila, as dependências das rotas de notificações e as regras de camadas do projeto. Os avisos de acesso direto ao Prisma e o ciclo de inicialização entre cliente e extensão RLS permanecem visíveis para migração incremental.

## Eventos da agenda e Web Push

Criações e remarcações públicas e internas usam a mesma trava por salão e dia. A transação do PostgreSQL adquire `pg_advisory_xact_lock` antes de verificar o horário. A trava termina automaticamente com a confirmação ou a reversão da gravação. O teste `appointmentsCharacterization.integration.spec.ts` verifica esse comportamento com duas conexões. A suíte `pushSubscriptions.integration.spec.ts` verifica a revogação de acesso e a transferência de um dispositivo entre contas.

Preservar os imports públicos dos casos de uso. Separar a gravação da agenda da publicação de eventos para que uma indisponibilidade do provedor não invalide uma reserva confirmada. A entrega é de melhor esforço e pode se perder se o processo terminar após a gravação. Uma fila persistente exigiria outro contrato de entrega.

1. Testar criação e cancelamento com e sem falha de gravação. Publicar somente depois de persistir, sem dados do cliente no push. A data do salão vai em `/app/appointments?date=AAAA-MM-DD`.
2. Separar a seleção de assinaturas por salão e usuário das chamadas ao provedor. Limitar o teste ao dispositivo solicitado e remover assinaturas expiradas sem apagar uma renovação concorrente.
3. Manter validação e autorização no HTTP. Centralizar a leitura das preferências e do histórico no módulo de notificações.

Validar com Vitest nos módulos de agendamentos e notificações, checagem de tipos e `npm run docs:check`. Para reverter, restaurar o conjunto de módulos e rotas correspondente. Não há migração de banco.

O registro, a consulta de estado e o teste de push exigem papel efetivo de dono. A remoção da própria assinatura segue disponível à equipe. `POST /api/notifications/push/subscriptions/status` recebe `{ endpoint }` e retorna `{ success: true, data: { enabled } }`. Um teste de cliente antigo sem endpoint só pode atingir até um aparelho da própria conta.

A unidade ativa pode diferir da unidade de origem do administrador. A busca inicial limita as inscrições à unidade de destino. A leitura de identidades consulta apenas id, papel e unidade de origem das contas ativas vinculadas àquelas inscrições, fora do contexto da unidade. `resolveActiveSession` revalida o acesso à unidade de destino antes da entrega. O módulo aceita endpoints HTTPS de FCM, Mozilla, Apple e Windows. Um novo provedor deve ser incluído e testado no adaptador.

### Próximas etapas

1. Isolar as consultas de horários livres e a gestão pública em repositórios. Validar conflito, agendamento e remarcação com a suíte de caracterização em PostgreSQL antes de ampliar a regra de dependências.
2. Separar a construção do cliente Prisma da extensão RLS, validando isolamento e rollback com PostgreSQL. Depois tornar ciclos novos impeditivos no CI.
