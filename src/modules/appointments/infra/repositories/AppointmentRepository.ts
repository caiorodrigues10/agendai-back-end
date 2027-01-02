import { occupiedMinutes, OCCUPANCY_SELECT } from "@/modules/appointments/utils/occupiedMinutes";
import { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { utcDayBounds } from "@/shared/utils/dateUtils";
import {
  buildAppointmentListWhere,
  buildAppointmentOrderBy,
} from "../../repositories/appointmentListWhere";
import { IAppointmentRepository } from "../../repositories/IAppointmentRepository";
import {
  ICreateAppointmentDTO,
  IUpdateAppointmentDTO,
  IAppointmentResponseDTO,
  IListAppointmentsQuery,
  IAvailabilitySlotDTO,
  AppointmentStatus,
  AppointmentModality,
} from "../../dtos/IAppointmentDTO";

type AppointmentWithRelations = Prisma.AppointmentGetPayload<{
  include: {
    service: { select: { name: true; price: true; area: true } };
    staff: { select: { name: true } };
    barbershop: { select: { name: true } };
    productReservations: true;
    items: true;
    addons: { select: { nameSnapshot: true; quantity: true } };
    _count: {
      select: {
        referenceImages: { where: { status: "ATTACHED" } };
      };
    };
  };
}>;

function mapToDTO(record: AppointmentWithRelations): IAppointmentResponseDTO {
  return {
    id: record.id,
    barbershopId: record.barbershopId,
    barbershopName: record.barbershop?.name ?? null,
    serviceId: record.serviceId,
    addons: (record.addons ?? []).map((a) => ({ name: a.nameSnapshot, quantity: a.quantity })),
    serviceName: record.service?.name ?? null,
    serviceArea: record.service?.area ?? null,
    servicePrice: record.service?.price ?? null,
    staffId: record.staffId ?? null,
    staffName: record.staff?.name ?? null,
    customerName: record.customerName,
    responsibleName: record.responsibleName ?? null,
    whatsapp: record.whatsapp,
    date: record.date,
    time: record.time,
    status: record.status as AppointmentStatus,
    source: record.source as IAppointmentResponseDTO["source"],
    publicAccessVersion: record.publicAccessVersion,
    clientId: record.clientId ?? null,
    clientPackageId: record.clientPackageId ?? null,
    petId: record.petId ?? null,
    petName: record.petName ?? null,
    caseId: record.caseId ?? null,
    caseName: record.caseName ?? null,
    practiceArea: record.practiceArea ?? null,
    modality: record.modality as AppointmentModality,
    meetingLink: record.meetingLink ?? null,
    reminderSentAt: record.reminderSentAt ?? null,
    listPrice: record.listPrice ?? null,
    discountAmount: record.discountAmount ?? null,
    totalPrice: record.totalPrice ?? null,
    comboId: record.comboId ?? null,
    comboName: record.comboName ?? null,
    promotionId: record.promotionId ?? null,
    promotionName: record.promotionName ?? null,
    promotionCode: record.promotionCode ?? null,
    items:
      record.items?.map((item) => ({
        id: item.id,
        kind: item.kind,
        serviceId: item.serviceId ?? null,
        comboId: item.comboId ?? null,
        name: item.name,
        unitListPrice: item.unitListPrice,
        quantity: item.quantity,
        listPrice: item.listPrice,
        discountAmount: item.discountAmount,
        finalPrice: item.finalPrice,
        durationMinutes: item.durationMinutes,
        promotionId: item.promotionId ?? null,
        promotionName: item.promotionName ?? null,
        promotionCode: item.promotionCode ?? null,
        commissionPercent: item.commissionPercent ?? null,
        commissionAmount: item.commissionAmount ?? null,
      })) ?? [],
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    reservedProducts:
      record.productReservations?.map((item) => ({
        id: item.id,
        productId: item.productId,
        productName: item.productName,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        imageUrl: item.imageUrl,
      })) ?? [],
    referenceImagesCount: record._count?.referenceImages ?? 0,
  };
}

const include = {
  service: { select: { name: true, price: true, area: true } },
  staff: { select: { name: true } },
  barbershop: { select: { name: true } },
  productReservations: true,
  items: { orderBy: { sortOrder: "asc" } },
  addons: { select: { nameSnapshot: true, quantity: true } },
  // Só a CONTAGEM das imagens anexadas (para o indicador do card). As URLs
  // assinadas continuam sendo geradas sob demanda, na rota da galeria.
  _count: {
    select: {
      referenceImages: { where: { status: "ATTACHED" } },
    },
  },
} as const;

/** YYYY-MM-DD no fuso America/Sao_Paulo (mesmo padrão de comparação de date do módulo). */
function todayInSaoPaulo(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export class AppointmentRepository implements IAppointmentRepository {
  async create(data: ICreateAppointmentDTO): Promise<IAppointmentResponseDTO> {
    if (!data.serviceId) {
      throw new AppError("Serviço é obrigatório", 400);
    }
    const record = await prisma.appointment.create({
      data: {
        barbershopId: data.barbershopId,
        serviceId: data.serviceId,
        staffId: data.staffId ?? null,
        customerName: data.customerName,
        responsibleName: data.responsibleName ?? null,
        whatsapp: data.whatsapp,
        date: new Date(data.date),
        time: data.time,
        status: "CONFIRMED",
        clientId: data.clientId ?? null,
        clientPackageId: data.clientPackageId ?? null,
        petId: data.petId ?? null,
        petName: data.petName ?? null,
        caseId: data.caseId ?? null,
        caseName: data.caseName ?? null,
        practiceArea: data.practiceArea ?? null,
        modality: data.modality ?? "IN_PERSON",
        meetingLink: data.meetingLink ?? null,
        source: data.source ?? "APP",
      },
      include,
    });
    return mapToDTO(record);
  }

  async findById(id: string): Promise<IAppointmentResponseDTO | null> {
    const record = await prisma.appointment.findUnique({
      where: { id },
      include,
    });
    return record ? mapToDTO(record) : null;
  }

  async list(
    barbershopId: string,
    query: IListAppointmentsQuery
  ): Promise<{ data: IAppointmentResponseDTO[]; total: number }> {
    const skip = (query.page - 1) * query.limit;

    const where = buildAppointmentListWhere(barbershopId, query);

    const [records, total] = await Promise.all([
      prisma.appointment.findMany({
        where,
        skip,
        take: query.limit,
        orderBy: buildAppointmentOrderBy(query.sort),
        include,
      }),
      query.includeTotal === false ? Promise.resolve(0) : prisma.appointment.count({ where }),
    ]);

    return { data: records.map(mapToDTO), total };
  }

  async update(id: string, data: IUpdateAppointmentDTO): Promise<IAppointmentResponseDTO> {
    const record = await prisma.appointment.update({
      where: { id },
      data: {
        ...(data.staffId !== undefined && { staffId: data.staffId }),
        ...(data.customerName !== undefined && {
          customerName: data.customerName,
        }),
        ...(data.whatsapp !== undefined && { whatsapp: data.whatsapp }),
        ...(data.date !== undefined && { date: new Date(data.date) }),
        ...(data.time !== undefined && { time: data.time }),
        ...(data.status !== undefined && { status: data.status }),
        ...(data.caseId !== undefined && { caseId: data.caseId }),
        ...(data.caseName !== undefined && { caseName: data.caseName }),
        ...(data.practiceArea !== undefined && { practiceArea: data.practiceArea }),
        ...(data.modality !== undefined && { modality: data.modality }),
        ...(data.meetingLink !== undefined && { meetingLink: data.meetingLink }),
      },
      include,
    });
    return mapToDTO(record);
  }

  async delete(id: string): Promise<void> {
    // Soft delete: apenas cancela
    await prisma.appointment.update({
      where: { id },
      data: { status: "CANCELLED" },
    });
  }

  async getOccupiedSlots(
    barbershopId: string,
    date: string,
    staffId?: string
  ): Promise<IAvailabilitySlotDTO[]> {
    const { gte, lt } = utcDayBounds(date);

    const records = await prisma.appointment.findMany({
      where: {
        barbershopId,
        status: "CONFIRMED",
        date: { gte, lt },
        ...(staffId
          ? {
              OR: [{ staffId }, { staffId: null }],
            }
          : {}),
      },
      select: {
        time: true,
        staffId: true,
        ...OCCUPANCY_SELECT,
      },
    });

    return records.map(
      (r) => ({
        time: r.time,
        staffId: r.staffId ?? null,
        durationMinutes: occupiedMinutes(r),
      })
    );
  }

  async findConfirmedForReminderToday(): Promise<IAppointmentResponseDTO[]> {
    // Janela larga (±1 dia sobre o dia de SP): o filtro fino por "hoje" é
    // feito no fuso de CADA salão no use case de lembretes.
    const { gte, lt } = utcDayBounds(todayInSaoPaulo());
    const widenedGte = new Date(gte.getTime() - 86_400_000);
    const widenedLt = new Date(lt.getTime() + 86_400_000);

    const records = await prisma.appointment.findMany({
      where: {
        status: "CONFIRMED",
        reminderSentAt: null,
        date: { gte: widenedGte, lt: widenedLt },
        // Agendamento vindo de planilha não recebe lembrete: o dono
        // importou histórico/roteiro, não marcou atendimento com o
        // cliente. O silêncio é a regra da importação.
        source: { not: "IMPORT" },
      },
      orderBy: [{ time: "asc" }],
      include,
    });

    return records.map(mapToDTO);
  }

  async findConfirmedForReminderTomorrow(): Promise<IAppointmentResponseDTO[]> {
    // Janela larga: o filtro por "amanhã" é feito no fuso de cada salão.
    const { gte, lt } = utcDayBounds(todayInSaoPaulo());
    const records = await prisma.appointment.findMany({
      where: {
        status: "CONFIRMED",
        reminderEveSentAt: null,
        date: { gte, lt: new Date(lt.getTime() + 2 * 86_400_000) },
        source: { not: "IMPORT" },
      },
      orderBy: [{ time: "asc" }],
      include,
    });

    return records.map(mapToDTO);
  }

  async markReminderSent(id: string): Promise<void> {
    await prisma.appointment.update({
      where: { id },
      data: { reminderSentAt: new Date() },
    });
  }
}
