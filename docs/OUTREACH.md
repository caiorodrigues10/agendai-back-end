# Divulgação da plataforma por WhatsApp (outreach)

Disparos da **própria plataforma** (você, dona do app) para leads que querem
conhecer o app. Não tem relação com clientes de salão: os envios de salão
continuam no módulo de campanhas do CRM e nos posts.

Usa uma **instância Evolution dedicada** (`EVOLUTION_OUTREACH_INSTANCE_NAME`),
separada da instância da plataforma (assistente do dono/contato) e da IA.
Se o número de divulgação for banido, o resto continua funcionando.

## Como funciona

1. Você importa leads (telefone + nome) — `POST /api/admin/outreach/leads/import`.
2. Cria uma campanha em rascunho com a mensagem — `POST /api/admin/outreach/campaigns`.
3. Confere o texto final — `POST /api/admin/outreach/campaigns/preview`.
4. Inicia — `POST /api/admin/outreach/campaigns/:id/start`.
5. Um worker (fila BullMQ `outreach`) envia **uma mensagem por vez**, com
   intervalo aleatório, só na janela comercial e até a cota diária.
6. Quem responde **SAIR** (ou "não quero", "parar"...) é bloqueado na hora.
   Quem responde qualquer outra coisa vira `REPLIED` e sai dos disparos
   (atendimento humano).

## Proteções embutidas

| Proteção | Padrão |
| --- | --- |
| Cota diária (global, todas as campanhas) | 30 envios/dia |
| Intervalo aleatório entre mensagens | 60 a 180 s |
| Janela de envio (horário de Brasília) | seg–sex, 9h–18h |
| Não recontactar quem recebeu há menos de | 30 dias |
| Pausa automática após falhas seguidas | 5 |
| Confere se o número tem WhatsApp antes de enviar | sim |
| Rodapé de descadastro anexado em TODA mensagem | sim |
| Só envia com a instância conectada | sim |
| Respeita a pausa global (`outboundPaused`) | sim |

Todos os limites são variáveis de ambiente (veja `.env.example`).
**Comece com 20–30 por dia por 1–2 semanas** e só então suba o limite.

## Configuração

1. Variáveis (`.env`):

```
EVOLUTION_OUTREACH_INSTANCE_NAME="agendai-divulgacao"
PUBLIC_API_URL="https://sua-api.com"        # usada para registrar o webhook
EVOLUTION_WEBHOOK_SECRET="<32+ caracteres>" # o mesmo já usado nos outros webhooks
```

2. Migração e client:

```bash
npx prisma migrate deploy
npx prisma generate
```

3. Crie e conecte a instância (usuário MASTER_ADMIN com permissão de gestão de WhatsApp):

```bash
# Com QR code (devolve qrBase64 para exibir/decodificar)
curl -X POST "$API/api/admin/outreach/instance/provision" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'

# Ou com código de pareamento (digite no WhatsApp > Aparelhos conectados)
curl -X POST "$API/api/admin/outreach/instance/provision" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"phoneNumber":"5511999999999"}'

# Conferir estado (open = conectado)
curl "$API/api/admin/outreach/instance" -H "Authorization: Bearer $TOKEN"
```

O `provision` também registra o webhook da instância em
`/api/webhooks/evolution/outreach` com o cabeçalho `x-webhook-secret`.
Sem o webhook, o descadastro por "SAIR" **não é recebido** — não dispare sem ele.

## Rotas (painel master)

| Método | Rota |
| --- | --- |
| GET | `/api/admin/outreach/overview` |
| GET | `/api/admin/outreach/instance` |
| POST | `/api/admin/outreach/instance/provision` |
| GET | `/api/admin/outreach/instance/qr` |
| POST | `/api/admin/outreach/instance/logout` |
| GET | `/api/admin/outreach/leads?status=&search=&page=&limit=` |
| POST | `/api/admin/outreach/leads/import` — `{ "leads":[{ "phone","name" }], "source":"..." }` ou `{ "text":"Maria;11912345678\n..." }` |
| POST | `/api/admin/outreach/leads/:id/opt-out` |
| GET/POST | `/api/admin/outreach/campaigns` |
| POST | `/api/admin/outreach/campaigns/preview` |
| GET | `/api/admin/outreach/campaigns/:id` e `/:id/recipients` |
| POST | `/api/admin/outreach/campaigns/:id/start` · `/pause` · `/resume` · `/cancel` |

Permissões: leitura usa `internal:whatsapp:read`; ações usam `internal:whatsapp:manage`.

## Modelo da mensagem

- `{{nome}}` vira o primeiro nome do lead (sem nome, o marcador some).
- `{olá|oi|e aí}` sorteia uma variação por envio (evita mensagens idênticas).
- O rodapé de descadastro (`OUTREACH_OPT_OUT_FOOTER`) é sempre anexado.

Exemplo:

```
{Olá|Oi} {{nome}}! Sou a [seu nome], do Agendai — um app de agendamento e gestão para salões e barbearias. Posso te mostrar como funciona em 2 minutos?
```

## Importante

- Use um **chip exclusivo** para a instância de divulgação.
- Divulgue só para quem tem alguma relação/interesse (lista própria, pedidos de
  contato, indicações). Lista comprada ou "fria" gera denúncia → banimento.
- A Evolution usa a conexão não oficial do WhatsApp Web: **não há garantia contra
  banimento**. Para volume maior, o caminho seguro é a API oficial da Meta.
- Registre a base legal do contato (LGPD) e mantenha o descadastro funcionando.

## Modo contínuo

A campanha em andamento puxa sozinha os contatos novos e não se encerra (use Cancelar).
Para voltar ao comportamento antigo: `OUTREACH_CONTINUOUS=false`.
