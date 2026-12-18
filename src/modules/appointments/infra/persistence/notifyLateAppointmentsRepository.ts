import { prisma } from "@/libs/prismaClient";

export const notifyLateAppointmentsRepository = {
  listAppointment(now: Date, dayMs: 86400000) {
    return prisma.appointment.findMany({
      where: {
        status: "CONFIRMED",
        date: { gte: new Date(now.getTime() - dayMs), lte: new Date(now.getTime() + dayMs) },
      },
      select: {
        id: true,
        barbershopId: true,
        customerName: true,
        whatsapp: true,
        time: true,
        date: true,
        clientId: true,
        publicAccessVersion: true,
        service: { select: { name: true } },
      },
    });
  },
  findBarbershopForLoadShopContext(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        name: true,
        whatsapp: true,
        queueAlertPhone: true,
        evolutionInstanceName: true,
        timezone: true,
      },
    });
  },
  findScheduleForLoadShopContext(barbershopId: string, dayOfWeek: number) {
    return prisma.schedule.findFirst({
      where: { barbershopId, dayOfWeek },
      select: { isOpen: true, openTime: true, closeTime: true },
    });
  },
  findAppointmentPolicyForLoadShopContext(barbershopId: string) {
    return prisma.appointmentPolicy.findUnique({
      where: { barbershopId },
      select: { lateToleranceMinutes: true },
    });
  },
};
