import { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { ISalonClientRepository } from "../../repositories/ISalonClientRepository";
import {
  ICreateSalonClientDTO,
  IUpdateSalonClientDTO,
  ISalonClientListQuery,
  ISalonClientResponseDTO,
  ISalonClientPackageSummaryDTO,
  ISalonClientAppointmentDTO,
} from "../../dtos/ISalonClientDTO";
import {
  salonClientCrmKey,
  salonClientPublicWhatsapp,
  upsertSalonClientRecord,
} from "../../utils/ensureSalonClient";
import {
  buildSalonClientListWhere,
  buildSalonClientOrderBy,
} from "../../repositories/salonClientListWhere";
import {
  activePackageWhere,
  isPackageActive,
} from "../../repositories/clientPackageActive";

type ClientListRecord = Prisma.SalonClientGetPayload<{
  include: {
    packages: {
      where: { status: "ACTIVE" };
      select: { remainingSessions: true };
    };
  };
}>;

const visitSelect = {
  id: true, completedAt: true, appointmentId: true, paymentMethod: true,
  service: { select: { name: true } },
} as const;

type ClientDetailRecord = Prisma.SalonClientGetPayload<{
  include: {
    packages: {
      include: {
        service: { select: { name: true } };
        package: { select: { name: true } };
      };
    };
    queueItems: { select: typeof visitSelect };
    appointments: {
      include: { service: { select: { name: true } } };
    };
  };
}>;

function mapList(record: ClientListRecord): ISalonClientResponseDTO {
  const remainingSessions = record.packages.reduce(
    (sum, p) => sum + p.remainingSessions,
    0
  );
  return {
    id: record.id,
    barbershopId: record.barbershopId,
    name: record.name,
    whatsapp: salonClientPublicWhatsapp(record.whatsapp),
    normalizedWhatsapp: record.normalizedWhatsapp,
    notes: record.notes,
    marketingOptIn: record.marketingOptIn,
    marketingOptInAt: record.marketingOptInAt,
    marketingOptInSource: record.marketingOptInSource,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    remainingSessions,
    activePackageCount: record.packages.length,
  };
}

function mapDetail(record: ClientDetailRecord): ISalonClientResponseDTO {
  const packages: ISalonClientPackageSummaryDTO[] = record.packages.map((p) => ({
    id: p.id,
    packageId: p.packageId,
    packageName: p.package?.name ?? null,
    serviceId: p.serviceId,
    serviceName: p.service?.name ?? null,
    totalSessions: p.totalSessions,
    remainingSessions: p.remainingSessions,
    status: p.status,
    purchasedAt: p.purchasedAt,
    expiresAt: p.expiresAt,
    pricePaid: p.pricePaid,
    paymentMethod: p.paymentMethod,
  }));
  const appointments: ISalonClientAppointmentDTO[] = record.appointments.map(
    (a) => ({
      id: a.id,
      serviceId: a.serviceId,
      serviceName: a.service?.name ?? null,
      date: a.date,
      time: a.time,
      status: a.status,
      paymentMethod: a.paymentMethod,
      clientPackageId: a.clientPackageId,
    })
  );
  const activePackages = record.packages.filter(
    (p) => p.barbershopId === record.barbershopId && isPackageActive(p)
  );
  const remainingSessions = activePackages.reduce(
    (sum, p) => sum + p.remainingSessions,
    0
  );

  return {
    id: record.id,
    barbershopId: record.barbershopId,
    name: record.name,
    whatsapp: salonClientPublicWhatsapp(record.whatsapp),
    normalizedWhatsapp: record.normalizedWhatsapp,
    notes: record.notes,
    marketingOptIn: record.marketingOptIn,
    marketingOptInAt: record.marketingOptInAt,
    marketingOptInSource: record.marketingOptInSource,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    remainingSessions,
    activePackageCount: activePackages.length,
    packages,
    appointments,
    queueVisits: (record.queueItems ?? []).flatMap(({ service, completedAt, ...visit }) =>
      completedAt ? [{ ...visit, completedAt, serviceName: service.name }] : []
    ),
  };
}

/**
 * Pacotes considerados na contagem da listagem: ativos (ACTIVE, com sessão
 * restante e não vencido) e do mesmo salão em contexto. A regra é a mesma do
 * filtro `hasActivePackage` — ver `repositories/clientPackageActive.ts`.
 *
 * É função (e não constante) porque `expiresAt` é avaliado a cada consulta.
 */
const listInclude = (barbershopId: string) => ({
  packages: {
    where: activePackageWhere(barbershopId),
    select: { remainingSessions: true },
  },
});

const detailInclude = {
  packages: {
    include: {
      service: { select: { name: true } },
      package: { select: { name: true } },
    },
    orderBy: { purchasedAt: "desc" as const },
  },
  queueItems: {
    where: { status: "COMPLETED" as const, completedAt: { not: null } },
    orderBy: { completedAt: "desc" as const },
    select: visitSelect,
    take: 50,
  },
  appointments: {
    include: { service: { select: { name: true } } },
    orderBy: [{ date: "desc" as const }, { time: "desc" as const }, { id: "asc" as const }],
    take: 50,
  },
};

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "P2002"
  );
}

export class SalonClientRepository implements ISalonClientRepository {

  async upsertFromVisit(
    barbershopId: string,
    name: string,
    whatsapp: string
  ): Promise<{ id: string } | null> {
    try {
      return await upsertSalonClientRecord(prisma, barbershopId, name, whatsapp);
    } catch {
      return null;
    }
  }

  async create(data: ICreateSalonClientDTO): Promise<ISalonClientResponseDTO> {
    try {
      const record = await prisma.salonClient.create({
        data: {
          barbershopId: data.barbershopId,
          name: data.name,
          whatsapp: data.whatsapp ?? "",
          normalizedWhatsapp: salonClientCrmKey(data.whatsapp ?? "", data.name),
          notes: data.notes ?? null,
          marketingOptIn: data.marketingOptIn ?? false,
          marketingOptInAt: data.marketingOptIn ? new Date() : null,
          marketingOptInSource: data.marketingOptInSource ?? null,
        },
        include: detailInclude,
      });
      return mapDetail(record);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError("Já existe cliente com este WhatsApp neste salão", 409);
      }
      throw err;
    }
  }

  async findById(id: string): Promise<ISalonClientResponseDTO | null> {
    const record = await prisma.salonClient.findUnique({
      where: { id },
      include: detailInclude,
    });
    return record ? mapDetail(record) : null;
  }

  async findByWhatsapp(
    barbershopId: string,
    whatsapp: string
  ): Promise<ISalonClientResponseDTO | null> {
    const normalizedWhatsapp = salonClientCrmKey(whatsapp, "");
    if (!normalizedWhatsapp) return null;
    const record = await prisma.salonClient.findFirst({
      where: { barbershopId, normalizedWhatsapp },
      include: detailInclude,
    });
    return record ? mapDetail(record) : null;
  }

  async list(
    query: ISalonClientListQuery & { barbershopId: string }
  ): Promise<{ data: ISalonClientResponseDTO[]; total: number }> {
    const skip = (query.page - 1) * query.limit;
    const where = buildSalonClientListWhere(query, query.barbershopId);

    const [records, total] = await Promise.all([
      prisma.salonClient.findMany({
        where,
        skip,
        take: query.limit,
        orderBy: buildSalonClientOrderBy(query.sort),
        include: listInclude(query.barbershopId),
      }),
      prisma.salonClient.count({ where }),
    ]);

    return { data: records.map(mapList), total };
  }

  async update(
    id: string,
    data: IUpdateSalonClientDTO
  ): Promise<ISalonClientResponseDTO> {
    try {
      const record = await prisma.salonClient.update({
        where: { id },
        data: {
          ...(data.name !== undefined && { name: data.name }),
          ...(data.whatsapp !== undefined && {
            whatsapp: data.whatsapp,
            normalizedWhatsapp: salonClientCrmKey(data.whatsapp, data.name ?? ""),
          }),
          ...(data.notes !== undefined && { notes: data.notes }),
          ...(data.marketingOptIn !== undefined && {
            marketingOptIn: data.marketingOptIn,
            marketingOptInAt: data.marketingOptIn ? new Date() : null,
            marketingOptInSource: data.marketingOptIn
              ? data.marketingOptInSource ?? "manual"
              : null,
          }),
          ...(data.marketingOptInSource !== undefined && { marketingOptInSource: data.marketingOptInSource }),
        },
        include: detailInclude,
      });
      return mapDetail(record);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError("Já existe cliente com este WhatsApp neste salão", 409);
      }
      throw err;
    }
  }

  async delete(id: string): Promise<void> {
    await prisma.salonClient.delete({ where: { id } });
  }
}
