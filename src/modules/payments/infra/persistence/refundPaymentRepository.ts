import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const refundPaymentRepository = {
  findPayment(paymentId: string) {
    return prisma.payment.findUnique({
      where: { id: paymentId },
    });
  },
  findRefundForSameRequest(paymentId: string, idempotencyKey: string) {
    return prisma.refund.findUnique({
      where: { paymentId_idempotencyKey: { paymentId, idempotencyKey } },
    });
  },
  findRefund(paymentId: string) {
    return prisma.refund.findFirst({
      where: { paymentId, status: { in: ["SUCCEEDED", "RECONCILIATION_REQUIRED"] } },
    });
  },
  createRefund(data: NonNullable<Prisma.RefundCreateArgs["data"]>) {
    return prisma.refund.create({ data });
  },
  findSubscription(paymentBarbershopId: string) {
    return prisma.subscription.findUnique({
      where: { barbershopId: paymentBarbershopId },
      select: { id: true, status: true },
    });
  },
  createAdminNotification(data: NonNullable<Prisma.AdminNotificationCreateArgs["data"]>) {
    return prisma.adminNotification.create({ data });
  },
  createAuditLog(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
  requireRefund(refundId: string) {
    return prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  },
  updateRefund({
    inputRefundId,
    providerConfirmed,
    providerResponse,
    message,
  }: {
    inputRefundId: string;
    providerConfirmed: boolean;
    providerResponse: { refundId: string; status: string; raw: unknown } | null;
    message: string;
  }) {
    return prisma.refund.update({
      where: { id: inputRefundId },
      data:
        providerConfirmed && providerResponse
          ? {
              status: "RECONCILIATION_REQUIRED",
              providerRefundId: providerResponse.refundId,
              errorMessage: null,
              lastReconciliationError: message,
              nextReconciliationAt: new Date(Date.now() + 60_000),
            }
          : { status: "FAILED", errorMessage: message },
    });
  },
};
