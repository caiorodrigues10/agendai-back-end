import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const publicAppointmentSelect = {
  id: true,
  barbershopId: true,
  serviceId: true,
  comboId: true,
  staffId: true,
  customerName: true,
  whatsapp: true,
  date: true,
  time: true,
  status: true,
  reminderSentAt: true,
  createdAt: true,
  updatedAt: true,
  publicAccessVersion: true,
  source: true,
  clientId: true,
  clientPackageId: true,
  petId: true,
  petName: true,
  modality: true,
  meetingLink: true,
  service: { select: { name: true, price: true, avgTimeMinutes: true } },
  staff: { select: { name: true } },
  barbershop: { select: { name: true, address: true, city: true } },
  client: { select: { name: true } },
} as const;

export const publicAppointmentManagementRepository = {
  findAppointment(where: NonNullable<Prisma.AppointmentFindFirstArgs["where"]>) {
    return prisma.appointment.findFirst({ where, select: publicAppointmentSelect });
  },
  upsertAppointmentPolicyForCancel(appointmentBarbershopId: string) {
    return prisma.appointmentPolicy.upsert({
      where: { barbershopId: appointmentBarbershopId },
      create: { barbershopId: appointmentBarbershopId },
      update: {},
    });
  },
  upsertAppointmentPolicyForReschedule(appointmentBarbershopId: string) {
    return prisma.appointmentPolicy.upsert({
      where: { barbershopId: appointmentBarbershopId },
      create: { barbershopId: appointmentBarbershopId },
      update: {},
    });
  },
};
