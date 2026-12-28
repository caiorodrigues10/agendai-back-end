import { normalizeText } from "../dateParser";
import type { OwnerBotCommand } from "./types";

/**
 * Liga e desliga o cancelamento e a remarcação feitos pelo cliente. É a mesma
 * regra de "Regras da agenda pública", nas configurações do site.
 */

// "aviso/alerta de cancelamento" é preferência do assistente, não esta regra.
const NOT_THIS = "^(?!.*\\b(alertas?|avisos?|lembretes?|notificac\\w*|mensage\\w*|como)\\b)";
const CHANGE =
  "(cancel(a|ar|em|amentos?)?|desmarc(a|ar|em|acao|acoes)?|remarc(a|ar|acao|acoes)?|remarquem?|reagend(a|ar|em|amentos?))\\b";

const VERBS =
  "desativ\\w*|desabilit\\w*|deslig\\w*|bloque\\w*|proib\\w*|ativ\\w*|habilit\\w*|liber\\w*|permit\\w*|liga|ligar";
const BOTH = /\b(os dois|as duas|ambos|ambas)\b/;
const OFF = /\b(nao|desativ\w*|desabilit\w*|deslig\w*|bloque\w*|proib\w*)\b/;
const ON = /\b(ativ\w*|habilit\w*|liber\w*|permit\w*|liga|ligar)\b/;

const line = (label: string, allowed: boolean) =>
  `${allowed ? "✅" : "🚫"} ${label}: ${allowed ? "liberado" : "bloqueado"}`;

export const clientPolicyCommands: OwnerBotCommand[] = [
  {
    id: "op.client.changes",
    category: "OPERACAO",
    risk: "WRITE",
    triggers: [
      new RegExp(
        `${NOT_THIS}.*\\b(${VERBS})\\b.{0,45}\\b${CHANGE}.*`
      ),
      new RegExp(`${NOT_THIS}.*\\bnao (deix\\w*|aceit\\w*)\\b.{0,30}\\b${CHANGE}.*`),
      new RegExp(`${NOT_THIS}.*\\bclientes? (nao )?(pode|podem|consegue|conseguem) (mais )?${CHANGE}.*`),
      // "desativar os dois" vale para cancelar e remarcar.
      new RegExp(`^(${VERBS}) (os dois|as duas|ambos|ambas)$`),
      /\b(regras?|politica) d[eo] (cancelamento|remarcacao)\b/,
    ],
    keywords: ["cancelamento", "remarcacao"],
    description: "Liberar ou bloquear o cliente de cancelar e remarcar",
    examples: ["desativar cancelamento", "desativar remarcação", "ativar cancelamento e remarcação"],
    async run(ctx, entities) {
      if (ctx.actor.role !== "OWNER" && ctx.actor.role !== "MASTER_ADMIN") {
        return { text: "Só o dono pode mudar essa regra." };
      }
      const text = normalizeText(entities.raw ?? "");
      const allow = OFF.test(text) ? false : ON.test(text) ? true : null;
      const current = await ctx.actions.clientChangePolicy(ctx.actor.barbershopId);

      if (allow === null) {
        return {
          text: [
            "O que o cliente pode fazer sozinho:",
            line("Cancelar", current.cancel),
            line("Remarcar", current.reschedule),
          ].join("\n"),
          suggestions: ["desativar cancelamento", "desativar remarcação"],
        };
      }

      const both = BOTH.test(text);
      const cancel = both || /\b(cancel|desmarc)/.test(text);
      const reschedule = both || /\b(remarc|remarqu|reagend)/.test(text);
      const what = [cancel && "cancelar (desmarcar)", reschedule && "remarcar"]
        .filter(Boolean)
        .join(" e ");
      if (!what) {
        return { text: 'Envie, por exemplo, "desativar cancelamento" ou "desativar remarcação".' };
      }
      const summary = `${allow ? "Liberar" : "Bloquear"} o cliente de ${what} o horário`;
      if (!ctx.confirmed) {
        return {
          text: `${summary}?\n\nConfirma? Responda 1-Sim ou 2-Não.`,
          confirmation: { summary },
        };
      }

      const patch = {
        ...(cancel ? { cancel: allow } : {}),
        ...(reschedule ? { reschedule: allow } : {}),
      };
      await ctx.actions.setClientChangePolicy(ctx.actor.barbershopId, patch);
      const next = { ...current, ...patch };
      return {
        text: [
          "Regra atualizada. Vale para o WhatsApp e para o link do cliente.",
          line("Cancelar", next.cancel),
          line("Remarcar", next.reschedule),
          "Você e sua equipe continuam podendo mudar a agenda.",
        ].join("\n"),
      };
    },
  },
];
