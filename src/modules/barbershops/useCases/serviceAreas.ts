import type { FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "@/libs/prismaClient";
import { assertShopAccess } from "../utils/assertShopAccess";
import { serviceAreasSchema, unionWeek } from "../utils/serviceAreas";

async function read(barbershopId: string) {
  const [shop, rows] = await Promise.all([
    prisma.barbershop.findUnique({ where: { id: barbershopId }, select: { serviceAreas: true } }),
    prisma.areaSchedule.findMany({ where: { barbershopId }, orderBy: { dayOfWeek: "asc" } }),
  ]);
  return {
    areas: (shop?.serviceAreas ?? []).map((area) => ({
      area,
      schedule: rows
        .filter((r) => r.area === area)
        .map(({ dayOfWeek, isOpen, openTime, closeTime }) => ({ dayOfWeek, isOpen, openTime, closeTime })),
    })),
  };
}

export async function getServiceAreas(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  assertShopAccess(request.user, id);
  return reply.send({ success: true, data: await read(id) });
}

export async function updateServiceAreas(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  assertShopAccess(request.user, id);
  const { areas } = serviceAreasSchema.parse(request.body);
  await prisma.$transaction([
    prisma.barbershop.update({ where: { id }, data: { serviceAreas: areas.map((a) => a.area!) } }),
    prisma.areaSchedule.deleteMany({ where: { barbershopId: id } }),
    prisma.areaSchedule.createMany({
      data: areas.flatMap((a) =>
        a.schedule.map((d) => ({
          barbershopId: id,
          area: a.area!,
          dayOfWeek: d.dayOfWeek!,
          isOpen: d.isOpen!,
          openTime: d.openTime!,
          closeTime: d.closeTime!,
        }))
      ),
    }),
    ...unionWeek(areas).map((d) =>
      prisma.schedule.upsert({
        where: { barbershopId_dayOfWeek: { barbershopId: id, dayOfWeek: d.dayOfWeek! } },
        create: { barbershopId: id, dayOfWeek: d.dayOfWeek!, isOpen: d.isOpen!, openTime: d.openTime!, closeTime: d.closeTime! },
        update: { isOpen: d.isOpen, openTime: d.openTime, closeTime: d.closeTime },
      })
    ),
  ]);
  return reply.send({ success: true, data: await read(id) });
}
