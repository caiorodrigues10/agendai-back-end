import { adminAccountsControllerRepository } from "@/modules/admin/infra/persistence/adminAccountsControllerRepository";
import type { Prisma, BusinessSegment } from "@prisma/client";
import { FastifyRequest, FastifyReply } from "fastify";

import { AppError } from "@/shared/errors/AppError";
import { accountAccessSummary } from "../utils/accountAccessSummary";
import {
  adminAccountsQuerySchema,
  adminAccountIdParamsSchema,
} from "../schemas/adminAccountsSchemas";

type AccountAttention = {
  id: string;
  severity: "danger" | "warning" | "info";
  title: string;
  description: string;
  to?: string;
};

const ACTIVE_SUBSCRIPTION_STATUSES = ["ACTIVE", "PAST_DUE", "TRIALING"] as const;

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

function accountWhere(query: {
  search?: string;
  status?: "active" | "inactive";
  approval?: "PENDING" | "APPROVED" | "REJECTED";
  segment?: BusinessSegment;
}): Prisma.BarbershopWhereInput {
  const where: Prisma.BarbershopWhereInput = {};
  if (query.status === "active") where.active = true;
  if (query.status === "inactive") where.active = false;
  if (query.approval) where.approvalStatus = query.approval;
  if (query.segment) where.businessSegment = query.segment;
  if (query.search) {
    where.OR = [
      { name: { contains: query.search, mode: "insensitive" } },
      { cnpj: { contains: query.search } },
      { whatsapp: { contains: query.search } },
      { address: { contains: query.search, mode: "insensitive" } },
      { city: { contains: query.search, mode: "insensitive" } },
    ];
  }
  return where;
}

export class AdminAccountsController {
  async list(request: FastifyRequest, reply: FastifyReply) {
    const { page, limit, search, status, approval, segment, sort } = adminAccountsQuerySchema.parse(
      request.query
    );

    const where = accountWhere({ search, status, approval, segment });
    const orderBy =
      sort === "name"
        ? { name: "asc" as const }
        : sort === "oldest"
          ? { createdAt: "asc" as const }
          : { createdAt: "desc" as const };

    const [accounts, total, activeCount, inactiveCount, pendingApproval] = await Promise.all([
      adminAccountsControllerRepository.listBarbershopForList({
        where,
        page,
        limit,
        orderBy,
        ACTIVE_SUBSCRIPTION_STATUSES,
      }),
      adminAccountsControllerRepository.countTotal(where),
      adminAccountsControllerRepository.countActive(where),
      adminAccountsControllerRepository.countInactive(where),
      adminAccountsControllerRepository.countPendingApproval(where),
    ]);

    const data = accounts.map(
      (account: {
        id: string;
        name: string;
        whatsapp: string;
        cnpj: string | null;
        address: string | null;
        city: string | null;
        active: boolean;
        approvalStatus: string;
        businessSegment: string;
        createdAt: Date;
        _count: { users: number; appointments: number; tickets: number; queue: number };
        subscriptions: {
          status: string;
          startDate: Date;
          endDate: Date | null;
          plan: { id: string; name: string; price: number; billingCycle: string };
        }[];
      }) => ({
        id: account.id,
        name: account.name,
        whatsapp: account.whatsapp,
        cnpj: account.cnpj,
        address: account.address,
        city: account.city,
        active: account.active,
        approvalStatus: account.approvalStatus,
        businessSegment: account.businessSegment,
        createdAt: account.createdAt,
        counts: account._count,
        subscription: account.subscriptions[0] ?? null,
      })
    );

    return reply.status(200).send({
      success: true,
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        summary: { total, active: activeCount, inactive: inactiveCount, pendingApproval },
      },
    });
  }

  async getAccount(request: FastifyRequest, reply: FastifyReply) {
    const { id } = adminAccountIdParamsSchema.parse(request.params);

    const shop = await adminAccountsControllerRepository.findBarbershopForGetAccount(id);

    if (!shop) throw new AppError("Conta não encontrada", 404);

    const now = Date.now();
    const since30d = new Date(now - THIRTY_DAYS_MS);
    const since14d = new Date(now - FOURTEEN_DAYS_MS);

    const [
      roleGroups,
      activeUsers,
      appointmentsTotal,
      appointments30d,
      completed30d,
      queueEntries,
      ticketsTotal,
      servicesActive,
      productsActive,
      clientsTotal,
      subscription,
      invoicesTotal,
      invoicesPaid,
      invoicesOverdue,
      invoicesPending,
      lastAppointment,
      ownerInvite,
      adminPlanGrant,
    ] = await Promise.all([
      adminAccountsControllerRepository.groupUserForGetAccount(id),
      adminAccountsControllerRepository.countUserForGetAccount(id),
      adminAccountsControllerRepository.countAppointmentsTotal(id),
      adminAccountsControllerRepository.countAppointments30d(id, since30d),
      adminAccountsControllerRepository.countCompleted30d(id, since30d),
      adminAccountsControllerRepository.countQueueItemForGetAccount(id),
      adminAccountsControllerRepository.countTicketForGetAccount(id),
      adminAccountsControllerRepository.countServiceForGetAccount(id),
      adminAccountsControllerRepository.countProductForGetAccount(id),
      adminAccountsControllerRepository.countSalonClientForGetAccount(id),
      adminAccountsControllerRepository.findSubscriptionForGetAccount(id),
      adminAccountsControllerRepository.countInvoicesTotal(id),
      adminAccountsControllerRepository.aggregateInvoiceForGetAccount(id),
      adminAccountsControllerRepository.countInvoicesOverdue(id),
      adminAccountsControllerRepository.countInvoicesPending(id),
      adminAccountsControllerRepository.findAppointmentForGetAccount(id),
      adminAccountsControllerRepository.findOwnerInviteForGetAccount(id),
      adminAccountsControllerRepository.findAdminPlanGrantForGetAccount(id),
    ]);

    const membersByRole: Record<string, number> = {};
    roleGroups.forEach((row: { role: string; _count: { _all: number } }) => {
      membersByRole[row.role] = row._count._all;
    });

    const membersTotal = roleGroups.reduce(
      (sum: number, row: { _count: { _all: number } }) => sum + row._count._all,
      0
    );

    const owners = membersByRole.OWNER ?? 0;
    const attention: AccountAttention[] = [];

    if (!shop.active) {
      attention.push({
        id: "inactive-shop",
        severity: "danger",
        title: "Conta inativa",
        description: "Os usuários deste salão não conseguem acessar o painel.",
        to: "/master/accounts",
      });
    }
    if (shop.approvalStatus === "PENDING") {
      attention.push({
        id: "pending-approval",
        severity: "warning",
        title: "Aprovação pendente",
        description: "O cadastro deste salão ainda não foi aprovado.",
        to: "/master/accounts",
      });
    }
    if (shop.approvalStatus === "REJECTED") {
      attention.push({
        id: "rejected",
        severity: "danger",
        title: "Cadastro rejeitado",
        description: shop.rejectionReason || "O cadastro deste salão foi rejeitado.",
        to: "/master/accounts",
      });
    }
    if (invoicesOverdue > 0) {
      attention.push({
        id: "overdue-invoices",
        severity: "danger",
        title: "Cobranças vencidas",
        description: `${invoicesOverdue} fatura(s) vencida(s) sem pagamento.`,
        to: "/master/billing",
      });
    }
    if (!subscription) {
      attention.push({
        id: "no-subscription",
        severity: "info",
        title: "Sem assinatura",
        description: "Este salão não possui assinatura ativa no momento.",
        to: "/master/billing",
      });
    }
    if (membersTotal > 0 && owners === 0) {
      attention.push({
        id: "no-owner",
        severity: "warning",
        title: "Sem dono na conta",
        description: "Nenhum usuário com papel de dono está vinculado a este salão.",
        to: "/master/accounts",
      });
    }
    if (
      appointmentsTotal > 0 &&
      (!lastAppointment || lastAppointment.date.getTime() < since14d.getTime())
    ) {
      attention.push({
        id: "inactive-14d",
        severity: "warning",
        title: "Sem agendamentos recentes",
        description: "Nenhum agendamento criado ou marcado nas últimas 2 semanas.",
        to: "/master/accounts",
      });
    }

    const activePlanGrant =
      adminPlanGrant && !adminPlanGrant.revokedAt
        ? {
            planId: adminPlanGrant.planId,
            planName: adminPlanGrant.plan.name,
            planPrice: adminPlanGrant.plan.price,
            planBillingCycle: adminPlanGrant.plan.billingCycle,
            planHasDashboard: adminPlanGrant.plan.hasDashboard,
            reason: adminPlanGrant.reason,
            grantedAt: adminPlanGrant.grantedAt,
          }
        : null;

    return reply.status(200).send({
      success: true,
      data: {
        shop,
        members: {
          total: membersTotal,
          active: activeUsers,
          byRole: membersByRole,
        },
        subscription,
        adminPlanGrant: activePlanGrant,
        access: accountAccessSummary(shop, subscription, new Date(), adminPlanGrant),
        invite: ownerInvite ?? null,
        billing: {
          invoicesTotal,
          paid: invoicesPaid._count._all,
          overdue: invoicesOverdue,
          pending: invoicesPending,
          sumPaid: invoicesPaid._sum.amount ?? 0,
        },
        usage: {
          appointments: appointmentsTotal,
          appointments30d,
          completed30d,
          queueEntries,
          tickets: ticketsTotal,
          servicesActive,
          productsActive,
          clients: clientsTotal,
          lastAppointment,
        },
        attention,
      },
    });
  }
}
