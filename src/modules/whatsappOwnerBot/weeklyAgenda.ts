import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezonePlugin from "dayjs/plugin/timezone";
import { prisma } from "@/libs/prismaClient";
import { evaluateBarbershopAccess } from "@/shared/services/barbershopAccessPolicy";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { isDemoTenant } from "@/modules/appointments/services/notifyClientCancellation";
import { getModuleLogger } from "@/shared/utils/logger";
import { groupByArea } from "./areaSummary";
import type { ServiceAreaKey } from "@/modules/barbershops/utils/serviceAreas";
import { EvolutionOwnerBotMessenger } from "./ownerBotMessenger";
import { ownerBotSafeLogError } from "./ownerBotPrivacy";

dayjs.extend(utc);
dayjs.extend(timezonePlugin);

/**
 * Agenda da semana: toda segunda, a partir das 7h (fuso do salão), o dono
 * recebe os agendamentos de segunda a domingo.
 */
const SEND_FROM_HOUR = 7;
const ACTION = "WEEKLY_AGENDA_SENT";
/** Acima disto a agenda é dividida em mais de uma mensagem. */
const MAX_MESSAGE_LENGTH = 3500;
const DAY_NAMES = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];

const logger = getModuleLogger("owner-bot:weekly-agenda");

export type WeeklyAppointment = {
  day: string;
  time: string;
  customerName: string;
  serviceName?: string | null;
  staffName?: string | null;
  area?: ServiceAreaKey | null;
};

export function buildWeeklyAgenda(monday: string, items: WeeklyAppointment[]): string[] {
  const start = dayjs.utc(monday);
  const total = `${items.length} ${items.length === 1 ? "agendamento" : "agendamentos"}`;
  const lines = [
    `📅 *Agenda da semana* (${start.format("DD/MM")} a ${start.add(6, "day").format("DD/MM")})`,
    `Total: ${total}.`,
  ];
  const totals = groupByArea(items, (item) => item.area);
  if (totals) lines.push(totals.map((g) => `${g.label}: ${g.items.length}`).join(" · "));
  const line = (item: WeeklyAppointment) => {
    const service = item.serviceName ? ` (${item.serviceName})` : "";
    const staff = item.staffName ? ` com ${item.staffName}` : "";
    return `• ${item.time} — ${item.customerName}${service}${staff}`;
  };
  DAY_NAMES.forEach((name, index) => {
    const date = start.add(index, "day");
    const day = date.format("YYYY-MM-DD");
    const list = items.filter((item) => item.day === day).sort((a, b) => a.time.localeCompare(b.time));
    lines.push("", `*${name}, ${date.format("DD/MM")}*`);
    if (!list.length) lines.push("Sem agendamentos.");
    const groups = totals && groupByArea(list, (item) => item.area);
    if (groups) {
      for (const group of groups) lines.push(`_${group.label}_`, ...group.items.map(line));
    } else {
      lines.push(...list.map(line));
    }
  });

  const messages: string[] = [];
  let current = "";
  for (const line of lines) {
    if (current && current.length + line.length + 1 > MAX_MESSAGE_LENGTH) {
      messages.push(current.trim());
      current = "";
    }
    current += `${line}\n`;
  }
  messages.push(current.trim());
  return messages;
}

export async function runWeeklyAgendas(now: Date = new Date()): Promise<number> {
  const settings = await getPlatformWhatsAppSettings();
  if (settings.outboundPaused || !settings.ownerBotGloballyEnabled) return 0;

  const links = await prisma.ownerBotLink.findMany({
    where: { revokedAt: null, user: { active: true, role: "OWNER" }, barbershop: { active: true } },
    select: {
      barbershopId: true,
      userId: true,
      normalizedPhone: true,
      barbershop: {
        select: {
          timezone: true,
          OwnerBotPreference: { select: { enabled: true, blocked: true } },
        },
      },
    },
  });

  const shops = new Map<string, typeof links>();
  for (const link of links) {
    shops.set(link.barbershopId, [...(shops.get(link.barbershopId) ?? []), link]);
  }

  const messenger = new EvolutionOwnerBotMessenger();
  let sent = 0;
  for (const [barbershopId, owners] of shops) {
    try {
      const shop = owners[0].barbershop;
      const prefs = shop.OwnerBotPreference;
      if (isDemoTenant(barbershopId)) continue;
      if (prefs && (!prefs.enabled || prefs.blocked)) continue;

      const local = dayjs(now).tz(shop.timezone || "America/Sao_Paulo");
      if (local.day() !== 1 || local.hour() < SEND_FROM_HOUR) continue;

      const already = await prisma.ownerBotActionLog.findFirst({
        where: { barbershopId, action: ACTION, createdAt: { gte: local.startOf("day").toDate() } },
        select: { id: true },
      });
      if (already) continue;

      const phones = new Set<string>();
      for (const owner of owners) {
        const access = await evaluateBarbershopAccess({
          barbershopId,
          userId: owner.userId,
          role: "OWNER",
          requirements: ["SUBSCRIPTION"],
          now,
        });
        if (access.allowed) phones.add(owner.normalizedPhone);
      }
      if (!phones.size) continue;

      // A data do agendamento é gravada como meia-noite UTC do dia.
      const monday = local.format("YYYY-MM-DD");
      const appointments = await prisma.appointment.findMany({
        where: {
          barbershopId,
          status: { not: "CANCELLED" },
          date: { gte: dayjs.utc(monday).toDate(), lt: dayjs.utc(monday).add(7, "day").toDate() },
        },
        select: {
          date: true,
          time: true,
          customerName: true,
          service: { select: { name: true, area: true } },
          staff: { select: { name: true } },
        },
      });
      const messages = buildWeeklyAgenda(
        monday,
        appointments.map((item) => ({
          day: item.date.toISOString().slice(0, 10),
          time: item.time,
          customerName: item.customerName,
          serviceName: item.service?.name,
          area: item.service?.area,
          staffName: item.staff?.name,
        }))
      );

      let delivered = false;
      for (const phone of phones) {
        for (const message of messages) {
          const ok = await messenger.send(phone, message);
          if (!ok) break;
          delivered = true;
        }
      }
      // Sem nenhuma entrega, a próxima rodada tenta de novo.
      if (!delivered) continue;

      await prisma.ownerBotActionLog.create({ data: { barbershopId, action: ACTION } });
      sent += 1;
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err), barbershopId },
        "Falha ao enviar a agenda da semana"
      );
    }
  }
  return sent;
}
