# Consultas de agenda, fila e notificações

Revisão em 14 de dezembro de 2026. Implementação coordenada com o frontend Vite.

## Horários disponíveis

O caso de uso reutiliza o salão e o expediente ao validar modo de operação e abertura.
No caminho normal há sete operações Prisma, incluindo a leitura da política.
A ausência da política usa aviso mínimo de 60 minutos, igual ao padrão do schema.
A consulta pública deixa de criar a política. A confirmação continua responsável pela
validação atômica da reserva.

## Agenda do painel

O carregamento inicial consulta o dia atual. A seleção de outro dia substitui o filtro.
Atualizações silenciosas do mesmo filtro são dispensadas enquanto sua consulta está pendente.

A primeira página mantém a contagem e os metadados existentes.
O parâmetro opcional `includeTotal=false` dispensa o count e os metadados nas
páginas seguintes. O cliente conserva o número de páginas obtido na primeira.
Com dez páginas, são onze operações de modelo em vez de vinte.

## Fila e relatórios

A interface operacional consulta somente estados ativos.
Os relatórios solicitam separadamente `GET /api/queue?status=history&page=1`.
Esse modo exige usuário autenticado, preserva a autorização por salão e retorna
até cem concluídos ou cancelados por página. O frontend consulta até cinco páginas,
mantendo um alcance de quinhentos registros de histórico.
O modo legado `status=all` continua disponível. Relatórios financeiros consolidados
continuam usando seus endpoints próprios.

## Rotinas de envio

Lembretes reutilizam a estimativa da fila e o salão durante cada execução.
Alertas de atraso obtêm o fuso na consulta do contexto do salão.
O bot obtém o fuso com as preferências. O reaproveitamento fica limitado à execução,
sem cache compartilhado entre salões ou requisições.

## Publicação

Publicar o backend antes do frontend, que passa a usar o modo history.
Os ganhos descritos são contagens de operações no código.
O desempenho no Render ainda precisa ser medido com tráfego representativo.
