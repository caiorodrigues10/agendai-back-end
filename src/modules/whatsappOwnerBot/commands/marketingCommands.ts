import { AppError } from "@/shared/errors/AppError";
import { maskPhone } from "../messages";
import { formatBRL } from "./money";
import { findByIdOrName, numberedList, suggestionsLine } from "./helpers";
import type { OwnerBotCommand } from "./types";

/**
 * Comandos de reputação e marketing.
 *
 * Envios em lote sempre passam por confirmação e respeitam o opt-out do
 * cliente (o envio usa a fila de notificações do app).
 */
export const marketingCommands: OwnerBotCommand[] = [
  {
    id: "rep.rating",
    category: "MARKETING",
    risk: "READ",
    triggers: [
      /\b(nota media|nota média|reputacao|reputação|avaliacao media|como estou avaliado)\b/,
      /\b(quanto|qual) (minha )?(nota(?! fiscal)|avaliacao)\b/,
    ],
    keywords: ["nota", "reputacao", "avaliacao"],
    description: "Nota média e reputação",
    examples: ["qual minha nota", "como está minha reputação"],
    async run(ctx) {
      const reputation = await ctx.actions.reputation(ctx.actor.barbershopId, ctx.actor);
      const avg = Number(reputation.avgRating ?? 0);
      const total = Number(reputation.totalReviews ?? 0);

      if (!total) {
        return {
          text: "Ainda não há avaliações publicadas.",
          suggestions: ["pedir avaliação", "clientes sumidos"],
        };
      }

      const nps = reputation.npsScore;
      return {
        text: [
          `Nota média: ${avg.toFixed(1).replace(".", ",")} ⭐ (${total} ${
            total === 1 ? "avaliação" : "avaliações"
          })`,
          nps !== null && nps !== undefined ? `NPS: ${Math.round(Number(nps))}` : null,
        ]
          .filter(Boolean)
          .join("\n"),
        suggestions: ["últimas avaliações", "pedir avaliação"],
      };
    },
  },

  {
    id: "rep.reviews",
    category: "MARKETING",
    risk: "READ",
    triggers: [
      /\b(ultimas avaliacoes|últimas avaliações|avaliacoes|avaliações|opinioes|opiniões)\b/,
      /\b(ver|ler) (as )?avaliacoes\b/,
    ],
    keywords: ["avaliacoes", "opinioes", "reviews"],
    description: "Últimas avaliações recebidas",
    examples: ["últimas avaliações"],
    async run(ctx) {
      const reviews = await ctx.actions.recentReviews(ctx.actor.barbershopId, 5);
      if (!reviews.length) {
        return {
          text: "Nenhuma avaliação publicada ainda.",
          suggestions: ["pedir avaliação", "nota média"],
        };
      }

      const lines = reviews.map((review, index) => {
        const stars = review.rating ? "⭐".repeat(Math.max(1, Math.round(review.rating))) : "⭐";
        const comment = review.comment ? ` — ${review.comment.slice(0, 120)}` : "";
        return `${index + 1}. ${stars} ${review.authorName ?? "cliente"}${comment}`;
      });

      return {
        text: `Últimas avaliações:\n${lines.join("\n")}`,
        suggestions: ["nota média", "responder avaliação"],
      };
    },
  },

  {
    id: "rep.request",
    category: "MARKETING",
    risk: "WRITE",
    triggers: [
      /\b(pedir|solicitar|pedido|convidar)\b.*\b(avaliacao|avaliação|review)\b/,
      /\bavaliacao\b.*\b(cliente|para o)\b/,
    ],
    keywords: ["pedir", "avaliacao", "review"],
    description: "Pedir avaliação a um cliente",
    examples: ["pedir avaliação para a Maria"],
    async run(ctx, entities) {
      const clients = entities.clientId
        ? [await ctx.actions.getClient(entities.clientId, ctx.actor)]
        : await ctx.actions.listClients(ctx.actor.barbershopId, {
            search: entities.clientName,
            limit: 8,
          });
      const match = findByIdOrName(
        clients,
        entities.clientId,
        entities.clientName,
        (item) => item.name
      );
      if (!match || match.ambiguousItems.length > 1) {
        if (!clients.length) {
          return {
            text: `Nenhum ${ctx.labels.client} cadastrado neste estabelecimento.`,
            suggestions: ["clientes sumidos"],
          };
        }
        const choices = match?.ambiguousItems.length ? match.ambiguousItems : clients;
        return {
          text: `Para qual ${ctx.labels.client}?\n${numberedList(
            choices.map((item) => ({
              label: `${item.name}${item.whatsapp ? ` — ${maskPhone(item.whatsapp)}` : ""}`,
            }))
          )}`,
          list: {
            kind: "CLIENTS",
            items: choices.map((item) => ({ id: item.id, label: item.name })),
            selection: { field: "clientName", idField: "clientId" },
          },
          flow: {
            kind: "COMMAND",
            step: "SELECT",
            commandId: "rep.request",
            pendingField: "clientName",
            prompt: `Para qual ${ctx.labels.client}? Responda com o número ou o nome da lista.`,
          },
          suggestions: [],
        };
      }

      if (!match.item.whatsapp) {
        return {
          text: `Este ${ctx.labels.client} não tem WhatsApp cadastrado.`,
          suggestions: ["atualizar telefone do cliente"],
        };
      }

      const summary = `Pedir avaliação para ${match.item.name} (${maskPhone(match.item.whatsapp)})`;
      if (!ctx.confirmed) {
        return {
          text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
          confirmation: { summary },
        };
      }

      const sent = await ctx.actions.sendToShopClient(
        ctx.actor.barbershopId,
        match.item.whatsapp,
        `Olá ${match.item.name}! Ficou tudo bem com seu último atendimento? Deixa uma avaliação? Obrigado!`,
        {
          clientId: match.item.id,
          idempotencyKey: ctx.operationId,
          type: "REVIEW_REQUESTED",
        }
      );

      if (!sent.ok) {
        throw new AppError("Falha transitória no envio do pedido de avaliação", 503);
      }

      return {
        text: `Pedido de avaliação agendado para envio para ${match.item.name}.`,
        affectedIds: [match.item.id],
        suggestions: ["nota média", "clientes sumidos"],
      };
    },
  },

  {
    id: "campaign.inactive",
    category: "MARKETING",
    risk: "SENSITIVE",
    triggers: [
      /\b(campanha|mensagem em massa|aviso em massa)\b.*\b(sumidos|inativos|clientes)\b/,
      /\b(mandar|enviar)\b.*\b(tudo|todos os clientes|clientes sumidos)\b/,
    ],
    keywords: ["campanha", "clientes", "sumidos"],
    description: "Campanha para clientes sumidos",
    examples: ["campanha para clientes sumidos"],
    broadcast: true,
    async run(ctx) {
      const insights = await ctx.actions.insights(ctx.actor.barbershopId, "90d");
      const inactive = insights.inactiveCustomers ?? [];
      if (!inactive.length) {
        return {
          text: "Nenhum cliente sumido nos últimos 90 dias — não há campanha para fazer.",
          suggestions: ["clientes sumidos", "faturamento do mês"],
        };
      }

      const message = `Oi! Passando para saber como você está. Gostaria de agendar um horário com a gente? 😊`;
      const summary = `Enviar campanha para ${inactive.length} clientes sumidos: "${message}"`;

      if (!ctx.confirmed) {
        return {
          text:
            `${summary}\n\n⚠️ Serão ${inactive.length} mensagens pelo WhatsApp do salão.\n` +
            "Para confirmar, digite CONFIRMAR.",
          confirmation: { summary, strong: true },
        };
      }

      const sent = await ctx.actions.sendCampaignToClients(
        ctx.actor.barbershopId,
        inactive.map((client) => ({ phone: client.whatsapp, name: client.customerName })),
        message,
        { type: "CAMPAIGN", respectOptOut: true }
      );

      return {
        text: `Campanha agendada para envio: ${sent.sent} de ${inactive.length} mensagens.${
          sent.failed ? ` ${sent.failed} falharam.` : ""
        }${sent.skipped ? ` ${sent.skipped} foram ignoradas.` : ""}`,
        suggestions: ["clientes sumidos", "faturamento do mês"],
      };
    },
  },
];

export { suggestionsLine, formatBRL };
