import { formatBRL } from "./money";
import { askedQueue, byQueue, chooseQueueText, queueLabel } from "./queueByArea";
import { todayInTimezone } from "../dateParser";
import { ownerBotSupports } from "../segmentProfiles";
import type { OwnerBotCommand, OwnerBotCommandContext } from "./types";

async function dayToClose(ctx: OwnerBotCommandContext) {
  const today = todayInTimezone(ctx.now, ctx.timezone);
  const nowTime = new Intl.DateTimeFormat("pt-BR", {
    timeZone: ctx.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ctx.now);
  const open = await ctx.actions.openDay(ctx.actor.barbershopId, today, ctx.timezone);
  const billed = new Set(open.billedAppointmentIds);
  // Horário que ainda não chegou fica como está; com check-in já foi atendido.
  const appointments = open.appointments.filter(
    (item) => !billed.has(item.id) && (item.status === "CHECKED_IN" || item.time <= nowTime)
  );
  const walkIns = open.queue.filter((item) => !item.appointmentId);
  return {
    appointments,
    serving: walkIns.filter((item) => item.status === "IN_CHAIR"),
    waiting: walkIns.filter((item) => item.status === "WAITING"),
  };
}

const names = (lines: string[]) =>
  lines.length > 20 ? [...lines.slice(0, 20), `… e mais ${lines.length - 20}`] : lines;

const plain = (text: string) =>
  text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const leaveQueueCommand: OwnerBotCommand = {
  id: "queue.leave",
  category: "AGENDA",
  risk: "WRITE",
  triggers: [
    /^(?!.*\b(como|me ensina|me explica|ensina|explica|tutorial|dicas?)\b).*\b(tirar|tira|tire|remover|remove|remova|excluir|exclui)\b.*\bfila\b.*$/,
    /^(?!.*\b(como|me ensina|me explica|ensina|explica|tutorial|dicas?)\b).*\b(saiu da fila|foi embora|desistiu|nao vai (mais )?esperar)\b.*$/,
  ],
  keywords: ["tirar", "remover", "fila"],
  description: "Tirar alguém da fila sem cobrar",
  examples: ["tirar da fila", "o João foi embora"],
  async run(ctx, entities) {
    if (!ownerBotSupports(ctx.segment, "COMPLETE")) {
      return { text: "Essa ação não está disponível para este tipo de estabelecimento." };
    }
    const today = todayInTimezone(ctx.now, ctx.timezone);
    const open = await ctx.actions.openDay(ctx.actor.barbershopId, today, ctx.timezone);
    if (!open.queue.length) return { text: "Não há ninguém na fila hoje. ✅" };

    // "tirar o João da fila" já escolhe, se só uma pessoa tiver esse nome.
    const words = plain(entities.raw ?? "").split(/\W+/);
    const named = open.queue.filter((item) => words.includes(plain(item.customerName).split(" ")[0]));
    const chosen = entities.appointmentId
      ? open.queue.find((item) => item.id === entities.appointmentId)
      : named.length === 1
        ? named[0]
        : undefined;

    if (!chosen) {
      if (entities.appointmentId) return { text: "Essa pessoa já saiu da fila. ✅" };
      const items = open.queue.map((item) => ({
        id: item.id,
        label: `${item.customerName} (${item.serviceName})`,
      }));
      return {
        text: `Quem você quer tirar da fila? Responda com o número ou o nome:\n${items
          .map((item, index) => `${index + 1}. ${item.label}`)
          .join("\n")}`,
        list: { kind: "QUEUE", items, selection: { field: "subject", idField: "appointmentId" } },
        flow: { kind: "COMMAND", step: "SELECT", commandId: "queue.leave" },
      };
    }

    // Quem fez check-in também vira falta, senão o horário seria cobrado no fechamento.
    const checkedIn = open.appointments.find(
      (item) => item.id === chosen.appointmentId && item.status === "CHECKED_IN"
    );
    const summary = `Tirar ${chosen.customerName} (${chosen.serviceName}) da fila sem cobrar${
      checkedIn ? ` e marcar falta no horário das ${checkedIn.time}` : ""
    }`;
    if (!ctx.confirmed) return { text: summary, confirmation: { summary } };

    if (checkedIn) await ctx.actions.markNoShow(checkedIn.id, ctx.actor);
    await ctx.actions.removeFromQueue(chosen.id, ctx.actor);
    return { text: `🚪 ${chosen.customerName} saiu da fila. Nada foi cobrado.` };
  },
};

const callNextCommand: OwnerBotCommand = {
  id: "queue.callNext",
  category: "AGENDA",
  risk: "WRITE",
  triggers: [
    /^(?!.*\b(como|me ensina|me explica|ensina|explica|tutorial|dicas?)\b)(?!.*\b(quem|qual)\b).*\b(chamar|chama|chame|manda|mandar)\b.*\b(proximo|proxima|seguinte|da fila)\b.*$/,
    /^(pode (vir|entrar) )?(o |a )?(proximo|proxima)( da fila)?( pode (vir|entrar))?$/,
    /^pode (vir|entrar) (o |a )?(proximo|proxima)$/,
  ],
  keywords: ["chamar", "proximo"],
  description: "Chamar o próximo da fila",
  examples: ["chamar próximo", "chama o próximo"],
  async run(ctx, entities) {
    if (!ownerBotSupports(ctx.segment, "COMPLETE")) {
      return { text: "Essa ação não está disponível para este tipo de estabelecimento." };
    }
    const today = todayInTimezone(ctx.now, ctx.timezone);
    const open = await ctx.actions.openDay(ctx.actor.barbershopId, today, ctx.timezone);
    const groups = byQueue(
      open.queue.filter((item) => item.status === "WAITING"),
      (item) => item.serviceArea,
      ctx.segment
    );
    const asked = askedQueue(entities?.raw ?? ctx.raw ?? "");
    if (!asked && groups.length > 1) {
      return {
        text: chooseQueueText(groups.map((g) => ({ key: g.key, first: g.items[0].customerName }))),
      };
    }
    const next = (asked ? groups.find((g) => g.key === asked) : groups[0])?.items[0];
    if (!next) {
      return {
        text: asked
          ? `Não há ninguém esperando em ${queueLabel(asked)}. ✅`
          : "Não há ninguém esperando na fila. ✅",
      };
    }

    // Se a fila mudar antes do "sim", o resumo muda e o robô pergunta de novo.
    const summary = `Chamar ${next.customerName} (${next.serviceName}) para o atendimento`;
    if (!ctx.confirmed) return { text: summary, confirmation: { summary } };

    await ctx.actions.callQueueItem(next.id, ctx.actor);
    return {
      text: `📣 ${next.customerName} está em atendimento. Se tiver WhatsApp cadastrado, o aviso de "chegou sua vez" é enviado.`,
      suggestions: ["encerrar", "fila agora"],
    };
  },
};

export const closeDayCommands: OwnerBotCommand[] = [
  callNextCommand,
  leaveQueueCommand,
  {
    id: "queue.closeAll",
    category: "AGENDA",
    risk: "WRITE",
    access: { permissions: ["FINANCE_MANAGE"] },
    triggers: [
      /^(?!.*\b(como|me ensina|me explica|ensina|explica|tutorial|dicas?)\b)(?!.*\b(caixa|amanha|ontem)\b).*\b(encerr\w*|finaliz\w*|conclu\w*|fech\w*|termin\w*|zera\w*|limpa\w*)\b.*\b(todas?|todos|tudo|geral|filas|atendimentos|o dia|expediente)\b.*$/,
    ],
    keywords: ["encerrar", "todas", "filas"],
    description: "Encerrar tudo o que ficou aberto hoje",
    examples: ["encerrar todas", "encerrar todas as filas"],
    async run(ctx) {
      if (!ownerBotSupports(ctx.segment, "COMPLETE")) {
        return { text: "Essa ação não está disponível para este tipo de estabelecimento." };
      }
      const { appointments, serving, waiting } = await dayToClose(ctx);
      const done = [...appointments, ...serving];

      if (!done.length && !waiting.length) {
        return { text: "Não há nada aberto para encerrar hoje. ✅" };
      }

      if (!ctx.confirmed) {
        const total = done.reduce((sum, item) => sum + item.price, 0);
        const summary = [
          "🏁 Encerrar o dia",
          ...(done.length
            ? [
                "",
                `✅ Concluir ${done.length} (${formatBRL(total)} no faturamento, sem forma de pagamento):`,
                ...names([
                  ...appointments.map((item) => `• ${item.time} — ${item.customerName}`),
                  ...serving.map((item) => `• Fila — ${item.customerName}`),
                ]),
              ]
            : []),
          ...(waiting.length
            ? [
                "",
                `🚪 Tirar da fila sem cobrar ${waiting.length}:`,
                ...names(waiting.map((item) => `• ${item.customerName}`)),
              ]
            : []),
          "",
          'Alguém foi embora, faltou ou pagou outro valor? Responda 2, resolva essa pessoa ("tirar da fila", "falta" ou "encerrar") e peça de novo.',
          ...(done.length ? ["Quem tiver WhatsApp pode receber o aviso de atendimento finalizado."] : []),
        ].join("\n");
        return { text: summary, confirmation: { summary } };
      }

      let failed = 0;
      const attempt = async (action: () => Promise<unknown>) => {
        try {
          await action();
          return 1;
        } catch {
          failed += 1;
          return 0;
        }
      };
      // Um por vez: cada conclusão grava financeiro e comissão.
      let completed = 0;
      let removed = 0;
      for (const item of appointments) {
        completed += await attempt(() => ctx.actions.completeAppointment(item.id, ctx.actor));
      }
      for (const item of serving) {
        completed += await attempt(() => ctx.actions.completeQueueItem(item.id, ctx.actor));
      }
      for (const item of waiting) {
        removed += await attempt(() => ctx.actions.removeFromQueue(item.id, ctx.actor));
      }

      return {
        text: [
          "🏁 Dia encerrado!",
          `• Concluídos: ${completed}`,
          `• Retirados da fila: ${removed}`,
          ...(failed ? [`• Não consegui fechar ${failed}. Envie "encerrar todas" de novo.`] : []),
        ].join("\n"),
        suggestions: ["resumo de hoje"],
      };
    },
  },
];
