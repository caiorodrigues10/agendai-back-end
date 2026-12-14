import type { Prisma } from "@prisma/client";
import type { IAppointmentResponseDTO } from "../dtos/IAppointmentDTO";

export const createdAppointmentInclude = {
  service: { select: { name: true, price: true } },
  staff: { select: { name: true } },
  barbershop: { select: { name: true } },
  productReservations: true,
  items: { orderBy: { sortOrder: "asc" } },
} as const satisfies Prisma.AppointmentInclude;

type CreatedAppointment = Prisma.AppointmentGetPayload<{ include: typeof createdAppointmentInclude }>;

export function mapCreatedAppointment(record: CreatedAppointment): IAppointmentResponseDTO {
  // Ordem das chaves alinhada ao mapToDTO do AppointmentRepository — as
  // respostas HTTP (snapshots de caracterização) serializam nessa ordem.
  return {
    id: record.id,
    barbershopId: record.barbershopId,
    barbershopName: record.barbershop?.name ?? null,
    serviceId: record.serviceId,
    serviceName: record.service?.name ?? null,
    servicePrice: record.service?.price ?? null,
    staffId: record.staffId ?? null,
    staffName: record.staff?.name ?? null,
    customerName: record.customerName,
    responsibleName: record.responsibleName ?? null,
    whatsapp: record.whatsapp,
    date: record.date,
    time: record.time,
    status: record.status as IAppointmentResponseDTO["status"],
    source: (record.source ?? "APP") as IAppointmentResponseDTO["source"],
    clientId: record.clientId ?? null,
    clientPackageId: record.clientPackageId ?? null,
    petId: record.petId ?? null,
    petName: record.petName ?? null,
    caseId: record.caseId ?? null,
    caseName: record.caseName ?? null,
    practiceArea: record.practiceArea ?? null,
    modality: (record.modality ?? 'IN_PERSON') as IAppointmentResponseDTO['modality'],
    meetingLink: record.meetingLink ?? null,
    reminderSentAt: record.reminderSentAt ?? null,
    // ─── Snapshot de preço (o servidor calculou; o cliente só lê) ──────────
    listPrice: record.listPrice ?? null,
    discountAmount: record.discountAmount ?? null,
    totalPrice: record.totalPrice ?? null,
    comboId: record.comboId ?? null,
    comboName: record.comboName ?? null,
    promotionId: record.promotionId ?? null,
    promotionName: record.promotionName ?? null,
    promotionCode: record.promotionCode ?? null,
    items: (record.items ?? []).map((item) => ({
      id: item.id,
      kind: item.kind as "SERVICE" | "COMBO" | "COMPONENT",
      serviceId: item.serviceId,
      comboId: item.comboId,
      name: item.name,
      unitListPrice: item.unitListPrice,
      quantity: item.quantity,
      listPrice: item.listPrice,
      discountAmount: item.discountAmount,
      finalPrice: item.finalPrice,
      durationMinutes: item.durationMinutes,
      promotionId: item.promotionId,
      promotionName: item.promotionName,
      promotionCode: item.promotionCode,
      commissionPercent: item.commissionPercent,
      commissionAmount: item.commissionAmount,
    })),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    reservedProducts: record.productReservations?.map((item) => ({
      id: item.id,
      productId: item.productId,
      productName: item.productName,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      imageUrl: item.imageUrl,
    })) ?? [],
  };
}