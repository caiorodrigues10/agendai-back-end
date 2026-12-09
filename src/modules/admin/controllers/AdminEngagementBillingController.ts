import type { FastifyReply, FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/libs/prismaClient";
import { spMonthStartOffset } from "@/modules/admin/utils/billingPeriod";

export const engagementBillingQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  filter: z.enum(["all", "paying", "late", "trial", "withoutSubscription"]).default("all"),
  cursor: z.string().uuid().optional(),
});

const PAGE_SIZE = 20;

type PaidInvoiceGroup = {
  subscriptionId: string;
  planId: string | null;
  _count: { _all: number };
  _sum: { amount: number | null };
  _max: { paidAt: Date | null };
};

export function paidMonthsEquivalent(
  groups: Array<{ planId: string | null; _count: { _all: number } }>,
  cycles: Map<string, string>,
  currentCycle: string,
): number {
  return groups.reduce((total, group) => {
    const cycle = (group.planId && cycles.get(group.planId)) || currentCycle;
    return total + group._count._all * (cycle === "YEARLY" ? 12 : 1);
  }, 0);
}

export class AdminEngagementBillingController {
  async summary(request: FastifyRequest, reply: FastifyReply) {
    const { search, filter, cursor } = engagementBillingQuerySchema.parse(request.query);
    const now = new Date();
    const periodStart = spMonthStartOffset(now, -11);
    const nextMonth = spMonthStartOffset(now, 1);
    const where: Prisma.BarbershopWhereInput = {
      ...(search ? { name: { contains: search, mode: "insensitive" } } : {}),
      ...(filter === "paying"
        ? { subscriptions: { some: { status: "ACTIVE", invoices: { some: { status: "PAID" } } } } }
        : filter === "late"
          ? { subscriptions: { some: { status: { in: ["PAST_DUE", "UNPAID"] } } } }
          : filter === "trial"
            ? { subscriptions: { some: { status: "TRIALING" } } }
            : filter === "withoutSubscription"
              ? { subscriptions: { none: {} } }
              : {}),
    };

    const [registered, matching, subscriptionStatuses, paying, paid30d, overdue, monthlyRows, shopsPage] = await Promise.all([
      prisma.barbershop.count(),
      prisma.barbershop.count({ where }),
      prisma.subscription.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.subscription.count({ where: { status: "ACTIVE", invoices: { some: { status: "PAID" } } } }),
      prisma.invoice.aggregate({
        where: { status: "PAID", paidAt: { gte: new Date(now.getTime() - 30 * 86_400_000), lte: now } },
        _sum: { amount: true },
      }),
      prisma.invoice.aggregate({
        where: { OR: [{ status: "OVERDUE" }, { status: "PENDING", dueDate: { lt: now } }] },
        _sum: { amount: true },
      }),
      prisma.$queryRaw<Array<{ month: Date; amount: number; invoices: number; shops: number }>>`
        SELECT date_trunc('month', (i."paidAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date AS month,
               COALESCE(SUM(i."amount"), 0)::double precision AS amount,
               COUNT(*)::integer AS invoices,
               COUNT(DISTINCT s."barbershopId")::integer AS shops
        FROM "invoices" i
        JOIN "subscriptions" s ON s."id" = i."subscriptionId"
        WHERE i."status" = 'PAID' AND i."paidAt" >= ${periodStart}::timestamp AND i."paidAt" < ${nextMonth}::timestamp
        GROUP BY 1 ORDER BY 1
      `,
      prisma.barbershop.findMany({
        where,
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: PAGE_SIZE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: {
          id: true,
          name: true,
          active: true,
          createdAt: true,
          subscriptions: {
            take: 1,
            select: {
              id: true,
              status: true,
              endDate: true,
              plan: { select: { name: true, billingCycle: true } },
            },
          },
        },
      }),
    ]);

    const page = shopsPage.slice(0, PAGE_SIZE);
    const subscriptionIds = page.flatMap((shop) => shop.subscriptions.map((sub) => sub.id));
    const [paidGroups, overdueGroups, nextDueGroups] = subscriptionIds.length
      ? await Promise.all([
          prisma.invoice.groupBy({
            by: ["subscriptionId", "planId"],
            where: { subscriptionId: { in: subscriptionIds }, status: "PAID" },
            _count: { _all: true }, _sum: { amount: true }, _max: { paidAt: true },
          }),
          prisma.invoice.groupBy({
            by: ["subscriptionId"],
            where: {
              subscriptionId: { in: subscriptionIds },
              OR: [{ status: "OVERDUE" }, { status: "PENDING", dueDate: { lt: now } }],
            },
            _sum: { amount: true },
          }),
          prisma.invoice.groupBy({
            by: ["subscriptionId"],
            where: { subscriptionId: { in: subscriptionIds }, status: "PENDING", dueDate: { gte: now } },
            _min: { dueDate: true },
          }),
        ])
      : [[], [], []] as const;

    const cycleIds = [...new Set(paidGroups.map((row) => row.planId).filter((id): id is string => Boolean(id)))];
    const paidPlans = cycleIds.length
      ? await prisma.plan.findMany({ where: { id: { in: cycleIds } }, select: { id: true, billingCycle: true } })
      : [];
    const cycles = new Map(paidPlans.map((plan) => [plan.id, plan.billingCycle]));
    const overdueBySubscription = new Map(overdueGroups.map((row) => [row.subscriptionId, row._sum.amount ?? 0]));
    const dueBySubscription = new Map(nextDueGroups.map((row) => [row.subscriptionId, row._min.dueDate]));
    const paidBySubscription = new Map<string, PaidInvoiceGroup[]>();
    for (const row of paidGroups) {
      const current = paidBySubscription.get(row.subscriptionId) ?? [];
      current.push(row);
      paidBySubscription.set(row.subscriptionId, current);
    }

    const statusCount = new Map(subscriptionStatuses.map((row) => [row.status, row._count._all]));
    const statusTotal = subscriptionStatuses.reduce((sum, row) => sum + row._count._all, 0);
    const monthMap = new Map(monthlyRows.map((row) => [row.month.toISOString().slice(0, 7), row]));
    const monthly = Array.from({ length: 12 }, (_, index) => {
      const date = spMonthStartOffset(now, index - 11);
      const key = date.toISOString().slice(0, 7);
      const row = monthMap.get(key);
      return { month: key, amount: row?.amount ?? 0, invoices: row?.invoices ?? 0, shops: row?.shops ?? 0 };
    });

    return reply.status(200).send({
      success: true,
      data: {
        generatedAt: now.toISOString(),
        summary: {
          registered,
          paying,
          trial: statusCount.get("TRIALING") ?? 0,
          late: (statusCount.get("PAST_DUE") ?? 0) + (statusCount.get("UNPAID") ?? 0),
          pending: statusCount.get("PENDING") ?? 0,
          canceled: statusCount.get("CANCELED") ?? 0,
          activeWithoutPaidInvoice: Math.max(0, (statusCount.get("ACTIVE") ?? 0) - paying),
          withoutSubscription: Math.max(0, registered - statusTotal),
          collected30d: paid30d._sum.amount ?? 0,
          overdueAmount: overdue._sum.amount ?? 0,
        },
        monthly,
        shops: page.map((shop) => {
          const subscription = shop.subscriptions[0] ?? null;
          const paid = subscription ? paidBySubscription.get(subscription.id) ?? [] : [];
          const paidInvoices = paid.reduce((sum, group) => sum + group._count._all, 0);
          const lastPaidAt = paid.reduce<Date | null>((latest, group) => {
            const value = group._max.paidAt;
            return value && (!latest || value > latest) ? value : latest;
          }, null);
          return {
            id: shop.id,
            name: shop.name,
            active: shop.active,
            createdAt: shop.createdAt,
            subscriptionStatus: subscription?.status ?? null,
            planName: subscription?.plan.name ?? null,
            billingCycle: subscription?.plan.billingCycle ?? null,
            endDate: subscription?.endDate ?? null,
            paidInvoices,
            paidMonthsEquivalent: subscription
              ? paidMonthsEquivalent(paid, cycles, subscription.plan.billingCycle)
              : 0,
            totalPaid: paid.reduce((sum, group) => sum + (group._sum.amount ?? 0), 0),
            lastPaidAt,
            overdueAmount: subscription ? overdueBySubscription.get(subscription.id) ?? 0 : 0,
            nextDueAt: subscription ? dueBySubscription.get(subscription.id) ?? null : null,
          };
        }),
        matching,
        nextCursor: shopsPage.length > PAGE_SIZE ? page[page.length - 1].id : null,
      },
    });
  }
}
