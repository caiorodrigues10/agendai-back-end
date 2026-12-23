import { formatBRL } from "./money";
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

export const closeDayCommands: OwnerBotCommand[] = [
  {
    id: "queue.closeAll",
    category: "AGENDA",
    risk: "WRITE",
    access: { permissions: ["FINANCE_MANAGE"] },
    triggers: [
      /^(?!.*\b(caixa|amanha|ontem)\b).*\b(encerr\w*|finaliz\w*|conclu\w*|fech\w*|termin\w*|zera\w*|limpa\w*)\b.*\b(todas?|todos|tudo|geral|filas|atendimentos|o dia)\b.*$/,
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
          "Alguém faltou ou pagou outro valor? Responda 2, resolva essa pessoa e peça de novo.",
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
