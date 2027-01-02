import { OCCUPANCY_SELECT } from "@/modules/appointments/utils/occupiedMinutes";
import { staffAreaWhere } from "@/modules/barbershops/utils/serviceAreas";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";
import { withShopContext } from "@/shared/utils/withShopContext";
import { listAddonLinks } from "../../utils/addonSelection";
import { CALENDAR_BLOCK_SELECT, calendarBlockWhere } from "../../utils/calendarBlocks";

export const appointmentQueriesRepository = {
  listServiceAddons(barbershopId: string, serviceId?: string, publicOnly = true) {
    return withShopContext(undefined, barbershopId, () =>
      listAddonLinks(prisma, barbershopId, { serviceId, publicOnly })
    );
  },

  async listAddonMinutes(barbershopId: string, appointmentId: string) {
    const rows = await withShopContext(undefined, barbershopId, async () =>
      prisma.appointmentAddon.findMany({
        where: { barbershopId, appointmentId },
        select: { durationMinutes: true, quantity: true },
      })
    );
    return rows.reduce((total, row) => total + row.durationMinutes * row.quantity, 0);
  },

  findBarbershopForShop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        timezone: true,
        active: true,
        operationMode: true,
        manualStatus: true,
        manualStatusSetAt: true,
        openingMode: true,
        queueClosedAt: true,
      },
    });
  },
  findService(serviceId: string, barbershopId: string) {
    return prisma.service.findFirst({
      where: { id: serviceId, barbershopId, active: true },
      select: { avgTimeMinutes: true, publicBookable: true, area: true },
    });
  },
  listAreaSchedule(barbershopId: string, area: "HAIR" | "NAILS" | "LASH") {
    return prisma.areaSchedule.findMany({ where: { barbershopId, area } });
  },
  listSchedule(where: NonNullable<Prisma.ScheduleFindManyArgs["where"]>) {
    return prisma.schedule.findMany({ where });
  },
  listUserForStaff(
    barbershopId: string,
    staffId: string | undefined,
    area?: "HAIR" | "NAILS" | "LASH" | null | Array<"HAIR" | "NAILS" | "LASH" | null>
  ) {
    return prisma.user.findMany({
      where: {
        barbershopId,
        active: true,
        role: { in: ["OWNER", "EMPLOYEE"] },
        ...(staffId ? { id: staffId } : {}),
        ...staffAreaWhere(Array.isArray(area) ? area : [area]),
      },
      select: { id: true },
      orderBy: { id: "asc" },
    });
  },
  listAppointment({
    barbershopId,
    day,
    next,
    staffId,
    excludeId,
  }: {
    barbershopId: string;
    day: Date;
    next: Date;
    staffId: string | undefined;
    excludeId?: string;
  }) {
    return prisma.appointment.findMany({
      where: {
        barbershopId,
        date: { gte: day, lt: next },
        status: "CONFIRMED",
        ...(excludeId ? { id: { not: excludeId } } : {}),
        ...(staffId ? { OR: [{ staffId }, { staffId: null }] } : {}),
      },
      select: { time: true, staffId: true, ...OCCUPANCY_SELECT },
    });
  },
  listCalendarBlock({
    barbershopId,
    next,
    day,
    staffId,
  }: {
    barbershopId: string;
    next: Date;
    day: Date;
    staffId: string | undefined;
  }) {
    return prisma.calendarBlock.findMany({
      where: {
        barbershopId,
        AND: [
          calendarBlockWhere(day, next),
          ...(staffId ? [{ OR: [{ staffId }, { staffId: null }] }] : []),
        ],
      },
      select: CALENDAR_BLOCK_SELECT,
    });
  },
  findAppointmentPolicy(barbershopId: string) {
    return prisma.appointmentPolicy.findUnique({
      where: { barbershopId },
      select: { bookingNoticeMinutes: true },
    });
  },
};
