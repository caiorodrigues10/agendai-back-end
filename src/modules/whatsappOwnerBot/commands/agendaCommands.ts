import { ownerBotToday } from "./periods";
import { formatBRL } from "./money";
import { maskPhone } from "../messages";
import { askedDate } from "./askedDate";
import { askedArea, freeTimes, freeTimesByArea } from "./freeTimes";
import { groupByArea } from "../areaSummary";
import { askedQueue, byQueue, chooseQueueText, queueLabel } from "./queueByArea";
import {
  findByIdOrName,
  numberedList,
  periodOrDefault,
  shortDate,
  suggestionsLine,
} from "./helpers";
import type { OwnerBotCommand, OwnerBotCommandContext } from "./types";

const listByArea = (groups: Array<{ label: string; times: string[] }>) =>
  groups
    .map((group) => `*${group.label}*\n${group.times.length ? listTimes(group.times) : "sem vagas"}`)
    .join("\n\n");

/** Linhas da agenda, separadas quando há duas ou mais modalidades. */
async function agendaLines<T extends { serviceId?: string | null }>(
  ctx: OwnerBotCommandContext,
  items: T[],
  line: (item: T, index: number) => string
): Promise<string> {
  const services = await ctx.actions.listServices(ctx.actor.barbershopId);
  const areaOf = new Map(services.map((service) => [service.id, service.area]));
  const groups = groupByArea(items, (item) => areaOf.get(item.serviceId ?? ""));
  if (!groups) return items.map(line).join("\n");
  let index = 0;
  return groups
    .map((group) => `*${group.label}*\n${group.items.map((item) => line(item, index++)).join("\n")}`)
    .join("\n");
}

/**
 * Comandos de agenda, fila e lista de espera.
 *
 * As ações de appointment (agendar, cancelar, remarcar, check-in, encerrar,
 * falta) continuam nos fluxos multi-passo do serviço — aqui elas só entram no
 * registry para o menu, a ajuda e o casamento de intenções.
 */
export const agendaCommands: OwnerBotCommand[] = [
  {
    id: "agenda.today",
    category: "AGENDA",
    risk: "READ",
    triggers: [
      /\b(agenda|horarios|atendimentos|servicos|consultas|banhos|ordens|aulas|lavagens|sessoes|audiencias)\b(?!.*\b(livres?|vagos?|vagas?|disponivel|disponiveis)\b).*\b(hoje|de hoje|de hj)\b/,
      /\b(hoje|de hoje|de hj)\b.*\b(agenda|horarios|atendimentos|clientes|pacientes|tutores|alunos|audiencias)\b/,
      /\bver (a )?agenda\b/,
      /\bminha agenda\b/,
      /\bo que (eu )?tenho hoje\b/,
      /^agenda$/,
      /\bagenda\b.*\bdia \d{1,2}\b/,
      /\b(quem|como (esta|ta)|o que (eu )?tenho|tem (alguem|cliente|algo)|alguem marcado)\b.*\b(dia \d{1,2}|\d{1,2}\/\d{1,2}|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/,
      /\bagenda\b.*\b\d{1,2}\/\d{1,2}\b/,
    ],
    keywords: ["agenda", "horarios", "hoje"],
    description: "Ver a agenda do dia",
    examples: ["agenda de hoje", "o que tenho hoje"],
    async run(ctx, entities) {
      const period = periodOrDefault(entities, ctx, "day");
      const today = ownerBotToday(ctx.timezone, ctx.now);
      // "dia 24", "24/12", "sexta": o dia que o dono pediu; sem dia, hoje.
      const date = askedDate(entities.raw, today) ?? today;
      const isToday = date === today;
      const day = isToday ? "hoje" : shortDate(date);
      const appointments = await ctx.actions.listAppointments(ctx.actor.barbershopId, date);
      const marked = appointments.filter((item) => item.status !== "CANCELLED");
      // Hoje, o que já foi concluído sai da lista (continua salvo no sistema).
      const pending = isToday ? marked.filter((item) => item.status !== "COMPLETED") : marked;
      // Com duas ou mais modalidades, a lista sai agrupada (a numeração segue a ordem mostrada).
      const services = pending.length ? await ctx.actions.listServices(ctx.actor.barbershopId) : [];
      const areaOf = new Map(services.map((service) => [service.id, service.area]));
      const groups = groupByArea(pending, (item) => areaOf.get(item.serviceId ?? ""));
      const active = groups ? groups.flatMap((group) => group.items) : pending;

      if (!active.length) {
        const byArea = await freeTimesByArea(ctx, date);
        const free = byArea ? null : await freeTimes(ctx, date);
        const availability = byArea
          ? `\n\nHorários livres ${day}:\n${listByArea(byArea)}`
          : free === null
            ? ""
            : free.length
              ? `\n\nHorários livres ${day}:\n${listTimes(free)}`
              : `\n\nNão há horários livres ${day} (salão fechado ou agenda encerrada).`;
        return {
          text: `${marked.length ? "Nenhum atendimento pendente" : "Ninguém marcado"} para ${day}${marked.length ? "" : " ainda"}.${isToday ? await upcoming(ctx, today) : ""}${availability}\n\nPara marcar um cliente, envie "agendar".`,
          suggestions: ["agendar", "fila agora"],
        };
      }

      const lines = active.map((item, index) => {
        const status = statusLabel(item.status);
        const header = groups?.find((group) => group.items[0] === item);
        return `${header ? `*${header.label}*\n` : ""}${index + 1}. ${item.time} — ${item.customerName} (${item.serviceName ?? ctx.labels.service}) [${status}]`;
      });

      return {
        text: truncateAgenda(
          `Agenda de ${day}:\n${lines.join("\n")}`
        ),
        list: {
          kind: "APPOINTMENTS",
          items: active.map((item) => ({
            id: item.id,
            label: `${item.time} — ${item.customerName} (${item.serviceName ?? ctx.labels.service})`,
          })),
        },
        suggestions: ["próximo cliente", "horários livres hoje", "fila agora"],
      };
    },
  },

  {
    id: "agenda.week",
    category: "AGENDA",
    risk: "READ",
    triggers: [
      /\b(agenda|horarios|atendimentos|clientes|audiencias)\b.*\b(semana|proximos 7|7 dias)\b/,
      /\bsemana (que vem|proxima)\b/,
    ],
    keywords: ["agenda", "semana"],
    description: "Ver a agenda da semana",
    examples: ["agenda da semana", "agenda dos próximos 7 dias"],
    async run(ctx, entities) {
      const period = periodOrDefault(entities, ctx, "week");
      const from = ownerBotToday(ctx.timezone, ctx.now);
      const toDate = new Date(period.to.getTime() + 24 * 3600 * 1000);
      const to = toDate.toISOString().slice(0, 10);
      const appointments = await ctx.actions.listAppointmentsRange(
        ctx.actor.barbershopId,
        from,
        to
      );
      const active = appointments.filter((item) => item.status !== "CANCELLED");

      if (!active.length) {
        return {
          text: "Não há horários marcados para esta semana.",
          suggestions: ["agenda de hoje", "agendar"],
        };
      }

      const byDate = new Map<string, typeof active>();
      for (const item of active) {
        const key = item.date.toISOString().slice(0, 10);
        const list = byDate.get(key) ?? [];
        list.push(item);
        byDate.set(key, list);
      }

      const blocks = await Promise.all(
        [...byDate.entries()].map(async ([date, items]) => {
          const lines = await agendaLines(
            ctx,
            items.sort((a, b) => a.time.localeCompare(b.time)),
            (item) =>
              `• ${item.time} ${item.customerName} (${item.serviceName ?? ctx.labels.service})`
          );
          return `${shortDate(date)}:\n${lines}`;
        })
      );

      return {
        text: truncateAgenda(`Agenda da semana:\n\n${blocks.join("\n\n")}`),
        suggestions: ["agenda de hoje", "próximo cliente", "clientes atrasados"],
      };
    },
  },

  {
    id: "agenda.next",
    category: "AGENDA",
    risk: "READ",
    triggers: [
      /^(?!.*\b(chamar|chama|chame|manda|mandar|pode vir|pode entrar)\b).*\b(proximo|proxima|que vem|seguinte)\b.*\b(cliente|paciente|aluno|tutor|atendimento)\b/,
      /\bquem (e|esta) o (proximo|proxima)\b/,
    ],
    keywords: ["proximo", "cliente"],
    description: "Próximo cliente da fila",
    examples: ["próximo cliente", "quem é o próximo"],
    async run(ctx, entities) {
      const waiting = await ctx.actions.listWaitingQueue(ctx.actor.barbershopId);
      const groups = byQueue(waiting, (item) => item.serviceArea, ctx.segment);
      const asked = askedQueue(entities?.raw ?? ctx.raw ?? "");
      if (!asked && groups.length > 1) {
        return {
          text: chooseQueueText(groups.map((g) => ({ key: g.key, first: g.items[0].customerName }))),
        };
      }
      const next = asked ? groups.find((g) => g.key === asked)?.items[0] : waiting[0];
      if (asked && !next) return { text: `Não há ninguém esperando em ${queueLabel(asked)}. ✅` };
      if (next) {
        return {
          text: `Próximo da ${ctx.labels.queue}: ${next.customerName} (${next.serviceName ?? ctx.labels.service}).\n\nEnvie "chamar próximo" para chamar.`,
          suggestions: ["chamar próximo", "fila agora"],
        };
      }

      const today = ownerBotToday(ctx.timezone, ctx.now);
      const appointments = await ctx.actions.listAppointments(ctx.actor.barbershopId, today);
      const nowTime = ctx.now.toISOString().slice(11, 16);
      const upcoming = appointments
        .filter((item) => item.status === "CONFIRMED" && item.time > nowTime)
        .sort((a, b) => a.time.localeCompare(b.time))[0];

      if (!upcoming) {
        return {
          text: `Não há ninguém na ${ctx.labels.queue} nem horário marcado para daqui para frente hoje.`,
          suggestions: ["agenda de hoje", "agendar"],
        };
      }

      return {
        text: `Próximo: ${upcoming.time} — ${upcoming.customerName} (${upcoming.serviceName ?? ctx.labels.service}).`,
        suggestions: ["check-in", "agenda de hoje"],
      };
    },
  },

  {
    id: "agenda.late",
    category: "AGENDA",
    risk: "READ",
    triggers: [/\b(atrasad|nao chegou|nao apareceram|atraso)\b/, /\bclientes?\b.*\batrasad/],
    keywords: ["atrasados", "clientes", "atraso"],
    description: "Clientes atrasados de hoje",
    examples: ["clientes atrasados", "quem ainda não chegou"],
    async run(ctx) {
      const today = ownerBotToday(ctx.timezone, ctx.now);
      const appointments = await ctx.actions.listAppointments(ctx.actor.barbershopId, today);
      const nowTime = ctx.now.toISOString().slice(11, 16);
      const late = appointments.filter(
        (item) => item.status === "CONFIRMED" && item.time < nowTime
      );

      if (!late.length) {
        return {
          text: "Nenhum cliente atrasado até agora. 🎉",
          suggestions: ["próximo cliente", "agenda de hoje"],
        };
      }

      const lines = late.map(
        (item, index) =>
          `${index + 1}. ${item.time} — ${item.customerName} (${item.serviceName ?? ctx.labels.service})`
      );
      return {
        text: truncateAgenda(
          `${late.length} ${late.length === 1 ? "cliente atrasado" : "clientes atrasados"}:\n${lines.join("\n")}`
        ),
        suggestions: ["avisar cliente atrasado", "agenda de hoje"],
      };
    },
  },

  {
    id: "agenda.free",
    category: "AGENDA",
    risk: "READ",
    triggers: [
      /\b(horarios|vagas|disponibilidade| livre|livres|vago|vaga)\b.*\b(hoje|amanha|amanhã|disponiveis|disponíveis|livres)\b/,
      /\bquando (posso|da pra|tenho)\b/,
      /\bhorarios livres\b/,
      /^(livres?|vagas?)$/,
      // Casa a frase inteira para ganhar de "horários ... hoje" (agenda do dia).
      /^.*\b(horarios?|vagas?)\b.*\b(livres?|vagos?|vagas?|disponivel|disponiveis)\b.*$/,
      /\b(horarios?|vagas?|livres?|disponivel|disponiveis)\b.*\b(dia \d{1,2}|\d{1,2}\/\d{1,2}|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/,
      /\bagenda de amanha\b/,
    ],
    keywords: ["horarios", "livres", "vagas"],
    description: "Horários livres",
    examples: ["horários livres amanhã", "tem vaga hoje?"],
    async run(ctx, entities) {
      const period = periodOrDefault(entities, ctx, "day");
      // O dia pedido ("amanhã", "dia 24"), não sempre hoje.
      const today = ownerBotToday(ctx.timezone, ctx.now);
      const asked = askedDate(entities.raw, today);
      const date = asked ?? ownerBotToday(ctx.timezone, period.from);
      const label = asked && asked !== today ? shortDate(asked) : period.label;
      const byArea = await freeTimesByArea(ctx, date, askedArea(entities.raw));
      if (byArea?.some((group) => group.times.length)) {
        return {
          text: `🟢 Horários livres (${label}):\n\n${listByArea(byArea)}\n\nPara marcar, envie "agendar".`,
          suggestions: ["agendar", "agenda de hoje"],
        };
      }
      const free = byArea ? [] : await freeTimes(ctx, date);

      if (!free?.length) {
        return {
          text: `Não achei horários livres para ${label}.`,
          suggestions: ["agenda de hoje", "agendar"],
        };
      }

      return {
        text: `🟢 Horários livres (${label}) — ${free.length}:\n\n${listTimes(free)}\n\nOutro dia? Envie \"horários livres amanhã\" ou \"horários livres dia 28\".\nPara marcar, envie \"agendar\".`,
        suggestions: ["agendar", "agenda de hoje"],
      };
    },
  },

  {
    id: "agenda.staff",
    category: "AGENDA",
    risk: "READ",
    triggers: [
      /\b(agenda|horarios|clientes)\b.*\b(da|do|da profissional|dele|dela)\b/,
      /\bcomo esta (a |o )?agenda\b/,
    ],
    keywords: ["agenda", "profissional"],
    description: "Agenda de um profissional",
    examples: ["agenda da Ana", "horários do João"],
    async run(ctx, entities) {
      const staff = await ctx.actions.listStaff(ctx.actor.barbershopId);
      const match = findByIdOrName(
        staff,
        entities.staffId,
        entities.staffName ?? entities.subject,
        (item) => item.name
      );
      if (!match || match.ambiguousItems.length > 1) {
        if (!staff.length) {
          return {
            text: "Não há profissionais cadastrados.",
            suggestions: ["agenda de hoje"],
          };
        }
        const choices = match?.ambiguousItems.length ? match.ambiguousItems : staff;
        return {
          text: `Não encontrei esse profissional. Quem está na equipe?\n${numberedList(
            choices.map((item) => ({ label: item.name }))
          )}`,
          list: {
            kind: "STAFF",
            items: choices.map((item) => ({ id: item.id, label: item.name })),
            selection: { field: "staffName", idField: "staffId" },
          },
          flow: {
            kind: "COMMAND",
            step: "SELECT",
            commandId: "agenda.staff",
            pendingField: "staffName",
            prompt: `Qual ${ctx.labels.professional}? Responda com o número ou o nome da lista.`,
          },
          suggestions: ["agenda de hoje"],
        };
      }

      const today = ownerBotToday(ctx.timezone, ctx.now);
      const appointments = await ctx.actions.listAppointments(ctx.actor.barbershopId, today);
      const mine = appointments.filter(
        (item) => item.staffId === match.item.id && item.status !== "CANCELLED"
      );

      if (!mine.length) {
        return {
          text: `${match.item.name} não tem horários marcados hoje.`,
          suggestions: ["agenda de hoje", "comissão do mês"],
        };
      }

      const lines = await agendaLines(
        ctx,
        mine.sort((a, b) => a.time.localeCompare(b.time)),
        (item, index) =>
          `${index + 1}. ${item.time} — ${item.customerName} (${item.serviceName ?? ctx.labels.service})`
      );
      return {
        text: truncateAgenda(`Agenda de ${match.item.name} hoje:\n${lines}`),
        suggestions: [`comissão do ${match.item.name}`, "agenda de hoje"],
      };
    },
  },

  {
    id: "queue.status",
    category: "AGENDA",
    risk: "READ",
    triggers: [
      /\b(fila|queue|espera|tempo de espera|status da fila)\b/,
      /\bcomo (esta|ta) a fila\b/,
      /^quem (esta|ta) aguardando$/,
      /^tem (alguem|gente) (esperando|aguardando)$/,
    ],
    keywords: ["fila", "espera", "status"],
    description: "Status da fila e tempo de espera",
    examples: ["como está a fila", "tempo de espera"],
    async run(ctx) {
      const waiting = await ctx.actions.listWaitingQueue(ctx.actor.barbershopId);
      const metrics = await ctx.actions.queueMetrics(ctx.actor.barbershopId);
      const avgWait = metrics?.averageWaitMinutes ?? metrics?.avgWaitMinutes ?? null;

      // Quanto esperaria quem entrasse agora, pela mesma conta dos avisos ao cliente.
      const waitFor = await ctx.actions.queueWait?.(ctx.actor.barbershopId);
      const services = waitFor ? await ctx.actions.listServices(ctx.actor.barbershopId) : [];
      const offered = byQueue(
        services.filter((s) => s.area && s.active !== false),
        (s) => s.area,
        ctx.segment
      ).map((g) => g.key);
      const groups = byQueue(waiting, (item) => item.serviceArea, ctx.segment);
      const keys = (["HAIR", "NAILS", "LASH", "OTHER"] as const).filter(
        (key) => offered.includes(key) || groups.some((g) => g.key === key)
      );
      const split = keys.length > 1;
      const inQueue = (key: string) => groups.find((g) => g.key === key)?.items ?? [];
      // A numeração segue a ordem mostrada; quem não coube vai para o fim da lista.
      const shown = split ? keys.flatMap((key) => inQueue(key).slice(0, 5)) : waiting.slice(0, 8);
      const ordered = [...shown, ...waiting.filter((item) => !shown.includes(item))];
      const line = (item: (typeof waiting)[number]) =>
        `${ordered.indexOf(item) + 1}. ${item.customerName} (${item.serviceName ?? ctx.labels.service})`;
      const arriving = (area: string | null) =>
        waitFor ? `Quem chegar agora espera cerca de ${waitFor(area)} min.` : "";

      const lines = split
        ? keys.flatMap((key) => [
            `\n*${queueLabel(key)}*: ${inQueue(key).length} esperando. ${arriving(key === "OTHER" ? null : key)}`.trimEnd(),
            ...inQueue(key).slice(0, 5).map(line),
          ])
        : shown.map(line);

      const waitText = split
        ? ""
        : waitFor
          ? arriving(keys[0] && keys[0] !== "OTHER" ? keys[0] : null)
          : typeof avgWait === "number"
            ? `Espera média: ${Math.round(avgWait)} min.`
            : "";

      return {
        text: truncateAgenda(
          [
            `${ctx.labels.queue[0].toUpperCase()}${ctx.labels.queue.slice(1)}: ${waiting.length} ${
              waiting.length === 1 ? "pessoa" : "pessoas"
            }.`,
            waitText,
            lines.length ? `${split ? "" : "\n"}${lines.join("\n")}` : "",
          ]
            .filter(Boolean)
            .join("\n")
        ),
        list: {
          kind: "QUEUE",
          items: ordered.map((item) => ({
            id: item.id,
            label: `${item.customerName} (${item.serviceName ?? ctx.labels.service})`,
          })),
        },
        suggestions: ["chamar próximo", "encerrar atendimento"],
      };
    },
  },

  {
    id: "waitlist.list",
    category: "AGENDA",
    risk: "READ",
    triggers: [
      /\b(lista de espera|espera)\b/,
      /\bquem (esta|ta) (na |nao )?esperando\b/,
      /\bquem (esta|ta) na espera\b/,
    ],
    keywords: ["lista", "espera"],
    description: "Ver a lista de espera",
    examples: ["lista de espera", "quem está esperando"],
    async run(ctx) {
      const entries = await ctx.actions.listWaitlist(ctx.actor.barbershopId, { status: "WAITING" });
      if (!entries.length) {
        return {
          text: "A lista de espera está vazia.",
          suggestions: ["agenda de hoje", "horários livres"],
        };
      }

      const lines = entries.map(
        (entry, index) =>
          `${index + 1}. ${entry.customerName} (${entry.serviceName ?? ctx.labels.service})${
            entry.whatsapp ? ` — ${maskPhone(entry.whatsapp)}` : ""
          }`
      );
      return {
        text: truncateAgenda(`Lista de espera (${entries.length}):\n${lines.join("\n")}`),
        list: {
          kind: "WAITLIST",
          items: entries.map((entry) => ({
            id: entry.id,
            label: `${entry.customerName} (${entry.serviceName ?? ctx.labels.service})`,
          })),
        },
        suggestions: ["oferecer vaga da lista de espera"],
      };
    },
  },

  {
    id: "waitlist.offer",
    category: "AGENDA",
    risk: "WRITE",
    triggers: [
      /\boferecer (uma )?vaga\b/,
      /\bchamar (da|do) (lista de espera|espera)\b/,
      /\bvaga (da|do) lista de espera\b/,
    ],
    keywords: ["oferecer", "vaga", "espera"],
    description: "Oferecer vaga da lista de espera",
    examples: ["oferecer vaga da lista de espera"],
    async run(ctx, entities) {
      const entries = await ctx.actions.listWaitlist(ctx.actor.barbershopId, { status: "WAITING" });
      if (!entries.length) {
        return { text: "A lista de espera está vazia.", suggestions: ["agenda de hoje"] };
      }

      const selected = entities.waitlistId
        ? entries.find((entry) => entry.id === entities.waitlistId)
        : undefined;
      if (!selected) {
        if (entities.waitlistId) {
          return {
            text: "Essa entrada da lista de espera não existe mais. Escolha outra.",
            list: {
              kind: "WAITLIST",
              items: entries.map((entry) => ({
                id: entry.id,
                label: `${entry.customerName} (${entry.serviceName ?? ctx.labels.service})`,
              })),
              selection: { field: "subject", idField: "waitlistId" },
            },
            flow: {
              kind: "COMMAND",
              step: "SELECT",
              commandId: "waitlist.offer",
              pendingField: "subject",
              prompt: "Para quem é a vaga? Responda com o número ou o nome da lista.",
            },
            suggestions: [],
          };
        }
        return {
          text: `Para quem é a vaga?\n${numberedList(
            entries.map((entry) => ({
              label: `${entry.customerName} (${entry.serviceName ?? ctx.labels.service})`,
            }))
          )}`,
          list: {
            kind: "WAITLIST",
            items: entries.map((entry) => ({
              id: entry.id,
              label: `${entry.customerName} (${entry.serviceName ?? ctx.labels.service})`,
            })),
            selection: { field: "subject", idField: "waitlistId" },
          },
          flow: {
            kind: "COMMAND",
            step: "SELECT",
            commandId: "waitlist.offer",
            pendingField: "subject",
            prompt: "Para quem é a vaga? Responda com o número ou o nome da lista.",
          },
          suggestions: [],
        };
      }

      if (!entities.date) {
        return {
          text: `Para que dia oferecer a vaga para ${selected.customerName}?`,
          flow: {
            kind: "COMMAND",
            step: "FIELD",
            commandId: "waitlist.offer",
            pendingField: "date",
            prompt: 'Para que dia? Responda "hoje", "amanha" ou dd/mm.',
            entities: { waitlistId: selected.id },
          },
          suggestions: [],
        };
      }

      if (!entities.time) {
        return {
          text: `Que horas oferecer a vaga para ${selected.customerName}?`,
          flow: {
            kind: "COMMAND",
            step: "FIELD",
            commandId: "waitlist.offer",
            pendingField: "time",
            prompt: "Que horas? (ex.: 17:00)",
            entities: { waitlistId: selected.id, date: entities.date },
          },
          suggestions: [],
        };
      }

      const staff = await ctx.actions.listStaff(ctx.actor.barbershopId);
      const explicitStaff = entities.staffId
        ? staff.find((item) => item.id === entities.staffId)
        : undefined;
      const preferredStaff = selected.preferredStaffId
        ? staff.find((item) => item.id === selected.preferredStaffId)
        : undefined;
      const selectedStaff =
        explicitStaff ?? preferredStaff ?? (staff.length === 1 ? staff[0] : undefined);
      if (!selectedStaff) {
        if (!staff.length) {
          return {
            text: "Não há profissionais ativos neste estabelecimento para receber a oferta.",
            suggestions: ["equipe"],
          };
        }
        return {
          text: `Qual ${ctx.labels.professional} deve receber a vaga?\n${numberedList(
            staff.map((item) => ({ label: item.name }))
          )}`,
          list: {
            kind: "STAFF",
            items: staff.map((item) => ({ id: item.id, label: item.name })),
            selection: { field: "staffName", idField: "staffId" },
          },
          flow: {
            kind: "COMMAND",
            step: "SELECT",
            commandId: "waitlist.offer",
            pendingField: "staffName",
            prompt: `Qual ${ctx.labels.professional}? Responda com o número ou o nome da lista.`,
            entities: {
              waitlistId: selected.id,
              date: entities.date,
              time: entities.time,
            },
          },
          suggestions: [],
        };
      }
      const staffId = selectedStaff.id;

      const summary = `Oferecer vaga para ${selected.customerName} em ${entities.date} às ${entities.time} com ${selectedStaff.name}`;
      if (!ctx.confirmed) {
        return {
          text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
          confirmation: { summary },
        };
      }

      await ctx.actions.offerWaitlistSlot(ctx.actor.barbershopId, selected.id, {
        date: entities.date,
        time: entities.time,
        staffId,
      });
      return {
        text: `Vaga oferecida para ${selected.customerName}.`,
        affectedIds: [selected.id],
        suggestions: ["lista de espera"],
      };
    },
  },

  {
    id: "waitlist.remove",
    category: "AGENDA",
    risk: "WRITE",
    triggers: [
      /\b(remover|tirar|sacar)\b.*\b(lista de espera|espera)\b/,
      /\bsaiu da (lista de espera|espera)\b/,
    ],
    keywords: ["remover", "espera"],
    description: "Remover alguém da lista de espera",
    examples: ["remover da lista de espera"],
    async run(ctx, entities) {
      const entries = await ctx.actions.listWaitlist(ctx.actor.barbershopId, { status: "WAITING" });
      if (!entries.length) {
        return { text: "A lista de espera está vazia.", suggestions: ["agenda de hoje"] };
      }

      const selected = entities.waitlistId
        ? entries.find((entry) => entry.id === entities.waitlistId)
        : undefined;
      if (!selected) {
        return {
          text: `Quem saiu da lista de espera?\n${numberedList(
            entries.map((entry) => ({
              label: `${entry.customerName} (${entry.serviceName ?? ctx.labels.service})`,
            }))
          )}`,
          list: {
            kind: "WAITLIST",
            items: entries.map((entry) => ({
              id: entry.id,
              label: `${entry.customerName} (${entry.serviceName ?? ctx.labels.service})`,
            })),
            selection: { field: "subject", idField: "waitlistId" },
          },
          flow: {
            kind: "COMMAND",
            step: "SELECT",
            commandId: "waitlist.remove",
            pendingField: "subject",
            prompt: "Quem saiu da lista de espera? Responda com o número ou o nome da lista.",
          },
          suggestions: [],
        };
      }

      const summary = `Remover ${selected.customerName} da lista de espera`;
      if (!ctx.confirmed) {
        return {
          text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
          confirmation: { summary },
        };
      }

      await ctx.actions.removeWaitlistEntry(ctx.actor.barbershopId, selected.id);
      return {
        text: `${selected.customerName} removido da lista de espera.`,
        affectedIds: [selected.id],
        suggestions: ["lista de espera"],
      };
    },
  },

  {
    id: "client.reminder",
    category: "AGENDA",
    risk: "WRITE",
    triggers: [
      /\b(reenviar|mandar|enviar)\b.*\b(lembrete|lembranca|lembrança)\b/,
      /\blembrete (do|para o) cliente\b/,
    ],
    keywords: ["lembrete", "cliente", "reenviar"],
    description: "Reenviar lembrete ao cliente",
    examples: ["reenviar lembrete do horário de hoje"],
    async run(ctx, entities) {
      const today = ownerBotToday(ctx.timezone, ctx.now);
      const appointments = await ctx.actions.listAppointments(ctx.actor.barbershopId, today);
      const pending = appointments.filter((item) => item.status === "CONFIRMED" && item.whatsapp);

      if (!pending.length) {
        return {
          text: "Não há horário confirmado de hoje para mandar lembrete.",
          suggestions: ["agenda de hoje"],
        };
      }

      const selected = entities.appointmentId
        ? pending.find((item) => item.id === entities.appointmentId)
        : undefined;
      if (!selected?.whatsapp) {
        return {
          text: `Para quem é o lembrete?\n${numberedList(
            pending.map((item) => ({
              label: `${item.time} — ${item.customerName} (${item.serviceName ?? ctx.labels.service})`,
            }))
          )}`,
          list: {
            kind: "APPOINTMENTS",
            items: pending.map((item) => ({
              id: item.id,
              label: `${item.time} — ${item.customerName}`,
            })),
            selection: { field: "subject", idField: "appointmentId" },
          },
          flow: {
            kind: "COMMAND",
            step: "SELECT",
            commandId: "client.reminder",
            pendingField: "subject",
            prompt: "Para quem é o lembrete? Responda com o número ou o nome da lista.",
          },
          suggestions: [],
        };
      }

      const summary = `Reenviar lembrete para ${selected.customerName} às ${selected.time}`;
      if (!ctx.confirmed) {
        return {
          text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
          confirmation: { summary },
        };
      }

      const sent = await ctx.actions.sendToShopClient(
        ctx.actor.barbershopId,
        selected.whatsapp,
        `Olá ${selected.customerName}! Lembrete do seu horário às ${selected.time} (${selected.serviceName ?? ctx.labels.service}).`,
        {
          clientId: null,
          idempotencyKey: ctx.operationId,
          type: "APPOINTMENT_REMINDER",
        }
      );
      if (!sent.ok) {
        throw new Error(sent.error ?? "WhatsApp indisponível");
      }

      return {
        text: `Lembrete agendado para envio para ${selected.customerName}.`,
        affectedIds: [selected.id],
        suggestions: ["agenda de hoje"],
      };
    },
  },

  // ─── Ações de appointment: entram no registry, executam pelos fluxos ───────

  {
    id: "appointment.schedule",
    category: "AGENDA",
    risk: "WRITE",
    triggers: [
      /\b(agendar|agende|marcar (um )?(horario|atendimento)|novo horario)\b/,
      /\bmarcar\b.*\b(corte|servico|atendimento|audiencia|horario)\b/,
    ],
    keywords: ["agendar", "horario", "marcar"],
    description: "Agendar um novo horário",
    examples: ["agendar um horário", "marcar corte amanhã às 10h"],
    async run() {
      return { text: "", flow: { kind: "SCHEDULE", step: "SERVICE" } };
    },
  },
  {
    id: "appointment.cancel",
    category: "AGENDA",
    risk: "WRITE",
    triggers: [
      /\b(cancelar|cancele|remover (o )?horario)\b(?!\s+(?:nota fiscal|campanha|post|assinatura|plano|pedido|compra|estoque|produto|servico|voucher|oferta|promocao|combo)\b)/,
      /\b(cancelar|cancele)\b.*\b(horario|atendimento|agendamento|agenda)\b/,
    ],
    keywords: ["cancelar", "horario"],
    description: "Cancelar um horário",
    examples: ["cancelar o horário das 10h"],
    async run() {
      return { text: "", flow: { kind: "CANCEL", step: "APPOINTMENT" } };
    },
  },
  {
    id: "appointment.reschedule",
    category: "AGENDA",
    risk: "WRITE",
    triggers: [/\b(remarcar|reagendar|mudar (a )?(data|horario|data e hora))\b/],
    keywords: ["remarcar", "reagendar", "horario"],
    description: "Remarcar um horário",
    examples: ["remarcar o horário do Pedro"],
    async run() {
      return { text: "", flow: { kind: "RESCHEDULE", step: "APPOINTMENT" } };
    },
  },
  {
    id: "appointment.walkin",
    category: "AGENDA",
    risk: "WRITE",
    triggers: [/\b(encaixe|encaixar|walk[\s-]?in|entrar na fila)\b|\b(colocar|coloca|botar|bota|adicionar|adiciona)\b.*\bna fila\b/],
    keywords: ["encaixe", "encaixar"],
    description: "Colocar na fila quem chegou sem hora",
    examples: ["encaixe", "colocar na fila"],
    async run() {
      return { text: "", flow: { kind: "WALK_IN", step: "SERVICE" } };
    },
  },
  {
    id: "appointment.checkin",
    category: "AGENDA",
    risk: "WRITE",
    triggers: [/\b(check[\s-]?in|registrar (a )?chegada|chegou)\b/],
    keywords: ["checkin", "chegada"],
    description: "Fazer check-in de quem chegou",
    examples: ["check-in da Maria", "a Maria chegou"],
    async run() {
      return { text: "", flow: { kind: "CHECK_IN", step: "APPOINTMENT" } };
    },
  },
  {
    id: "appointment.complete",
    category: "AGENDA",
    risk: "WRITE",
    triggers: [
      /\b(encerrar|encerra|finalizar|finaliza|terminar|concluir|conclui|finalizei|fechar)\b(?!.*\b(todas?|todos|tudo|geral|filas|atendimentos|dia|caixa)\b).*\b(atendimento|servico|corte|consulta|sessao|audiencia|fila|cliente)\b/,
      /^(encerrar|encerra|finalizar|finaliza|concluir|conclui|finalizei)$/,
    ],
    keywords: ["encerrar", "finalizar", "atendimento"],
    description: "Encerrar atendimento e chamar o próximo",
    examples: ["encerrar atendimento", "finalizei o corte do João"],
    async run() {
      return { text: "", flow: { kind: "COMPLETE", step: "APPOINTMENT" } };
    },
  },
  {
    id: "appointment.noshow",
    category: "AGENDA",
    risk: "WRITE",
    triggers: [/\b(falta|no show|nao compareceu|nao veio|desistiu)\b/],
    keywords: ["falta", "compareceu", "desistiu"],
    description: "Marcar falta",
    examples: ["marcar falta do Pedro", "a Maria não veio"],
    async run() {
      return { text: "", flow: { kind: "NO_SHOW", step: "APPOINTMENT" } };
    },
  },
];

function statusLabel(status: string): string {
  switch (status) {
    case "CONFIRMED":
      return "confirmado";
    case "CHECKED_IN":
      return "na fila";
    case "COMPLETED":
      return "concluído";
    case "CANCELLED":
      return "cancelado";
    case "NO_SHOW":
      return "falta";
    default:
      return status;
  }
}

function truncateAgenda(text: string): string {
  return text.length > 1400 ? `${text.slice(0, 1397)}...` : text;
}

export { formatBRL, suggestionsLine };

/** Os próximos marcados nos 30 dias seguintes, para o dono não achar que sumiram. */
async function upcoming(ctx: OwnerBotCommandContext, today: string): Promise<string> {
  const day = (offset: number) =>
    new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  const appointments = await ctx.actions.listAppointmentsRange(
    ctx.actor.barbershopId,
    day(1),
    day(30)
  );
  const next = appointments
    .filter((item) => item.status !== "CANCELLED")
    .map((item) => ({ ...item, ymd: item.date.toISOString().slice(0, 10) }))
    .filter((item) => item.ymd > today)
    .sort((a, b) => `${a.ymd} ${a.time}`.localeCompare(`${b.ymd} ${b.time}`));
  if (!next.length) return "";

  const lines = next
    .slice(0, 5)
    .map(
      (item) =>
        `• ${shortDate(item.ymd)} ${item.time} — ${item.customerName} (${item.serviceName ?? ctx.labels.service})`
    );
  if (next.length > 5) lines.push(`…e mais ${next.length - 5}`);
  return `\n\nPróximos marcados:\n${lines.join("\n")}`;
}

/** Até 24 horários; avisa quando há mais. */
/** Todos os horários, separados por período para ler fácil no celular. */
function listTimes(times: string[]): string {
  const periods = [
    { label: "🌅 *Manhã*", from: "00:00", to: "12:00" },
    { label: "☀️ *Tarde*", from: "12:00", to: "18:00" },
    { label: "🌙 *Noite*", from: "18:00", to: "24:00" },
  ];
  return periods
    .map(({ label, from, to }) => {
      const list = times.filter((time) => time >= from && time < to);
      return list.length ? `${label}\n${list.join(", ")}` : "";
    })
    .filter(Boolean)
    .join("\n\n");
}
