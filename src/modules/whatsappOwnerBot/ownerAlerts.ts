/**
 * Alertas periódicos do dono. Cada salão é avaliado uma vez por hora, entre 8h
 * e 20h no fuso dele, e cada tipo sai no máximo uma vez por dia.
 */
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import { prisma } from "@/libs/prismaClient";
import { claimOncePer } from "@/shared/services/humanPause";
import { fetchEvolutionConnectionStateStrict } from "@/shared/services/evolutionApiService";
import { getShopTimezone } from "@/modules/financial/ledger/shopTime";
import { GoalRepository } from "@/modules/goals/goalRepository";
import { requestContext } from "@/shared/infra/http/requestContext";
import { getModuleLogger } from "@/shared/utils/logger";
import { createOwnerBotActions } from "./ownerBotActions";
import { queueOwnerAlert } from "./ownerAlertSender";
import { OWNER_BOT_ALERT_LABELS, type OwnerBotAlertType } from "./ownerBotPreferences";
import { ownerBotSafeLogError } from "./ownerBotPrivacy";
import { formatBRL } from "./commands/money";

dayjs.extend(utc);
dayjs.extend(timezone);

const logger = getModuleLogger("owner-bot:alerts");

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Horários livres que começam nas próximas 2 horas. */
export function slotsInNextTwoHours(slots: Array<{ time: string }>, nowTime: string): string[] {
  const from = minutes(nowTime);
  const times = slots
    .map((slot) => slot.time)
    .filter((time) => minutes(time) > from && minutes(time) <= from + 120);
  return [...new Set(times)].sort();
}

/** Passou da metade do prazo e está mais de 20 pontos atrás do ritmo. */
export function isGoalAtRisk(percentage: number, start: Date, end: Date, today: string): boolean {
  const day = (value: Date | string) => dayjs.utc(value).startOf("day");
  const total = day(end).diff(day(start), "day") + 1;
  const elapsed = (day(today).diff(day(start), "day") + 1) / total;
  return elapsed >= 0.5 && elapsed <= 1 && percentage < elapsed * 100 - 20;
}

type Check = (barbershopId: string, today: string, nowTime: string) => Promise<string | null>;

function buildChecks(): Partial<Record<OwnerBotAlertType, Check>> {
  const actions = createOwnerBotActions();
  const goals = new GoalRepository();
  return {
    FREE_SLOT: async (shop, today, nowTime) => {
      const free = slotsInNextTwoHours(await actions.availability(shop, today), nowTime);
      return free.length
        ? `Há horário vago nas próximas 2h: ${free.slice(0, 6).join(", ")}.`
        : null;
    },
    LOW_STOCK: async (shop) => {
      const low = await actions.lowStockProducts(shop);
      if (!low.length) return null;
      const list = low.slice(0, 8).map((item) => `• ${item.name}: ${item.stockQty}`);
      return `Estoque baixo em ${low.length} produto(s):\n${list.join("\n")}`;
    },
    GOAL_RISK: async (shop, today) => {
      const date = new Date(`${today}T00:00:00Z`);
      const active = await prisma.professionalGoal.findMany({
        where: { barbershopId: shop, startDate: { lte: date }, endDate: { gte: date } },
        select: {
          id: true,
          startDate: true,
          endDate: true,
          professional: { select: { name: true } },
        },
        take: 50,
      });
      const behind: string[] = [];
      for (const goal of active) {
        const progress = await goals.getProgress(goal.id, shop);
        if (progress && isGoalAtRisk(progress.percentage, goal.startDate, goal.endDate, today)) {
          behind.push(`• ${goal.professional.name}: ${progress.percentage}% da meta`);
        }
      }
      return behind.length ? `Metas em risco:\n${behind.slice(0, 8).join("\n")}` : null;
    },
    PAYMENT_DUE: async (shop, today) => {
      const end = dayjs.utc(today).endOf("day");
      const [expenses, subscription] = await Promise.all([
        prisma.expense.findMany({
          where: {
            barbershopId: shop,
            paidAt: null,
            dueDate: { gte: end.subtract(8, "day").toDate(), lte: end.toDate() },
          },
          select: { title: true, amount: true },
          take: 20,
        }),
        prisma.subscription.findUnique({ where: { barbershopId: shop }, select: { status: true } }),
      ]);
      const lines = expenses.map((item) => `• ${item.title}: ${formatBRL(item.amount)}`);
      if (subscription && ["PAST_DUE", "UNPAID"].includes(subscription.status)) {
        lines.push("• Assinatura do sistema pendente");
      }
      return lines.length
        ? `Pagamentos vencendo ou vencidos:\n${lines.slice(0, 8).join("\n")}`
        : null;
    },
    INSTANCE_OFFLINE: async (shop) => {
      const instance = await actions.shopInstanceName(shop);
      if (!instance) return null;
      return (await fetchEvolutionConnectionStateStrict(instance)) === "close"
        ? "O WhatsApp do estabelecimento está desconectado. Reconecte pelo painel."
        : null;
    },
  };
}

export async function runOwnerAlerts(now: Date = new Date()): Promise<number> {
  const shops = await prisma.ownerBotLink.findMany({
    where: { revokedAt: null },
    select: { barbershopId: true },
    distinct: ["barbershopId"],
    take: 1000,
  });
  const checks = buildChecks();
  let sent = 0;

  for (const { barbershopId } of shops) {
    try {
      const local = dayjs(now).tz(await getShopTimezone(barbershopId));
      if (local.hour() < 8 || local.hour() >= 20) continue;
      if (!(await claimOncePer(`alerts:${barbershopId}`, 60 * 60))) continue;
      const today = local.format("YYYY-MM-DD");
      // As consultas respeitam o isolamento por estabelecimento (RLS).
      await requestContext.run({ barbershopId }, async () => {
        for (const [type, check] of Object.entries(checks) as Array<[OwnerBotAlertType, Check]>) {
          try {
            const message = await check(barbershopId, today, local.format("HH:mm"));
            if (!message) continue;
            sent += await queueOwnerAlert(barbershopId, {
              type,
              key: `owner-alert:${type}:${barbershopId}:${today}`,
              message: `*Alerta: ${OWNER_BOT_ALERT_LABELS[type]}*\n\n${message}`,
              sourceId: barbershopId,
            });
          } catch (err) {
            logger.warn(
              { err: ownerBotSafeLogError(err), barbershopId, type },
              "Alerta não avaliado"
            );
          }
        }
      });
    } catch (err) {
      logger.warn({ err: ownerBotSafeLogError(err), barbershopId }, "Falha nos alertas do salão");
    }
  }
  return sent;
}
