import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const adminAccountsControllerRepository = {
  listBarbershopForList({
    where,
    page,
    limit,
    orderBy,
    ACTIVE_SUBSCRIPTION_STATUSES,
  }: {
    where: Prisma.BarbershopWhereInput;
    page: number;
    limit: number;
    orderBy:
      | { name: "asc"; createdAt?: undefined }
      | { createdAt: "asc"; name?: undefined }
      | { createdAt: "desc"; name?: undefined };
    ACTIVE_SUBSCRIPTION_STATUSES: readonly ["ACTIVE", "PAST_DUE", "TRIALING"];
  }) {
    return prisma.barbershop.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy,
      select: {
        id: true,
        name: true,
        whatsapp: true,
        cnpj: true,
        address: true,
        city: true,
        active: true,
        approvalStatus: true,
        businessSegment: true,
        createdAt: true,
        _count: {
          select: { users: true, appointments: true, tickets: true, queue: true },
        },
        subscriptions: {
          where: { status: { in: [...ACTIVE_SUBSCRIPTION_STATUSES] } },
          take: 1,
          orderBy: { createdAt: "desc" },
          select: {
            status: true,
            startDate: true,
            endDate: true,
            plan: { select: { id: true, name: true, price: true, billingCycle: true } },
          },
        },
      },
    });
  },
  countTotal(where: Prisma.BarbershopWhereInput) {
    return prisma.barbershop.count({ where });
  },
  countActive(where: Prisma.BarbershopWhereInput) {
    return prisma.barbershop.count({ where: { ...where, active: true } });
  },
  countInactive(where: Prisma.BarbershopWhereInput) {
    return prisma.barbershop.count({ where: { ...where, active: false } });
  },
  countPendingApproval(where: Prisma.BarbershopWhereInput) {
    return prisma.barbershop.count({
      where: { ...where, approvalStatus: "PENDING" },
    });
  },
  findBarbershopForGetAccount(id: string) {
    return prisma.barbershop.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        whatsapp: true,
        cnpj: true,
        address: true,
        city: true,
        active: true,
        approvalStatus: true,
        rejectionReason: true,
        createdAt: true,
        updatedAt: true,
        operationMode: true,
        businessSegment: true,
        onboardingCompletedAt: true,
        onboardingCurrentStep: true,
        organizationId: true,
      },
    });
  },
  groupUserForGetAccount(id: string) {
    return prisma.user.groupBy({
      by: ["role"],
      where: { barbershopId: id, deletedAt: null },
      _count: { _all: true },
    });
  },
  countUserForGetAccount(id: string) {
    return prisma.user.count({ where: { barbershopId: id, deletedAt: null, active: true } });
  },
  countAppointmentsTotal(id: string) {
    return prisma.appointment.count({ where: { barbershopId: id } });
  },
  countAppointments30d(id: string, since30d: Date) {
    return prisma.appointment.count({ where: { barbershopId: id, createdAt: { gte: since30d } } });
  },
  countCompleted30d(id: string, since30d: Date) {
    return prisma.appointment.count({
      where: { barbershopId: id, status: "COMPLETED", createdAt: { gte: since30d } },
    });
  },
  countQueueItemForGetAccount(id: string) {
    return prisma.queueItem.count({ where: { barbershopId: id } });
  },
  countTicketForGetAccount(id: string) {
    return prisma.ticket.count({ where: { barbershopId: id } });
  },
  countServiceForGetAccount(id: string) {
    return prisma.service.count({ where: { barbershopId: id, active: true } });
  },
  countProductForGetAccount(id: string) {
    return prisma.product.count({ where: { barbershopId: id, active: true } });
  },
  countSalonClientForGetAccount(id: string) {
    return prisma.salonClient.count({ where: { barbershopId: id } });
  },
  findSubscriptionForGetAccount(id: string) {
    return prisma.subscription.findUnique({
      where: { barbershopId: id },
      select: {
        id: true,
        status: true,
        startDate: true,
        endDate: true,
        cancelDate: true,
        cancelReason: true,
        createdAt: true,
        plan: { select: { id: true, name: true, price: true, billingCycle: true } },
      },
    });
  },
  countInvoicesTotal(id: string) {
    return prisma.invoice.count({ where: { subscription: { barbershopId: id } } });
  },
  aggregateInvoiceForGetAccount(id: string) {
    return prisma.invoice.aggregate({
      where: { subscription: { barbershopId: id }, status: "PAID" },
      _count: { _all: true },
      _sum: { amount: true },
    });
  },
  countInvoicesOverdue(id: string) {
    return prisma.invoice.count({
      where: { subscription: { barbershopId: id }, status: "OVERDUE" },
    });
  },
  countInvoicesPending(id: string) {
    return prisma.invoice.count({
      where: { subscription: { barbershopId: id }, status: "PENDING" },
    });
  },
  findAppointmentForGetAccount(id: string) {
    return prisma.appointment.findFirst({
      where: { barbershopId: id },
      orderBy: [{ date: "desc" }, { time: "desc" }],
      select: { id: true, date: true, time: true, status: true },
    });
  },
  findOwnerInviteForGetAccount(id: string) {
    return prisma.ownerInvite.findFirst({
      where: { barbershopId: id },
      orderBy: { createdAt: "desc" },
      select: {
        email: true,
        status: true,
        expiresAt: true,
        acceptedAt: true,
        createdAt: true,
      },
    });
  },
  findAdminPlanGrantForGetAccount(id: string) {
    return prisma.adminPlanGrant.findUnique({
      where: { barbershopId: id },
      select: {
        planId: true,
        reason: true,
        grantedAt: true,
        revokedAt: true,
        plan: { select: { name: true, price: true, billingCycle: true, hasDashboard: true } },
      },
    });
  },
};
