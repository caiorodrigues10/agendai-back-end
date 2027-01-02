import { z } from "zod";
import { requestContext } from "@/shared/infra/http/requestContext";
import type { FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "@/libs/prismaClient";
import { assertShopAccess } from "../utils/assertShopAccess";
import { SERVICE_AREAS, serviceAreasSchema, unionWeek } from "../utils/serviceAreas";

async function read(barbershopId: string) {
  const [shop, rows, staff] = await Promise.all([
    prisma.barbershop.findUnique({ where: { id: barbershopId }, select: { serviceAreas: true } }),
    prisma.areaSchedule.findMany({ where: { barbershopId }, orderBy: { dayOfWeek: "asc" } }),
    prisma.user.findMany({
      where: { barbershopId, active: true, role: { in: ["OWNER", "EMPLOYEE"] } },
      select: { id: true, name: true, serviceAreas: true },
      orderBy: [{ staffOrder: "asc" }, { createdAt: "asc" }],
    }),
  ]);
  return {
    staff: staff.map((m) => ({ id: m.id, name: m.name, areas: m.serviceAreas })),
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
  const { areas, staff = [] } = serviceAreasSchema.parse(request.body);
  const offered = areas.map((a) => a.area!);
  await prisma.$transaction([
    prisma.barbershop.update({ where: { id }, data: { serviceAreas: areas.map((a) => a.area!) } }),
    // Só equipe deste salão; modalidade que o salão não oferece é descartada.
    ...staff.map((member) =>
      prisma.user.updateMany({
        where: { id: member.id, barbershopId: id },
        data: { serviceAreas: (member.areas ?? []).filter((a) => offered.includes(a)) },
      })
    ),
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

/** Tela Equipe: muda só as modalidades de uma pessoa, sem mexer nos horários. */
export async function updateStaffAreas(request: FastifyRequest, reply: FastifyReply) {
  const { id, userId } = request.params as { id: string; userId: string };
  assertShopAccess(request.user, id);
  const { areas } = z.object({ areas: z.array(z.enum(SERVICE_AREAS)).max(3) }).parse(request.body);
  const shop = await prisma.barbershop.findUnique({ where: { id }, select: { serviceAreas: true } });
  await prisma.user.updateMany({
    where: { id: userId, barbershopId: id },
    data: { serviceAreas: areas.filter((a) => shop?.serviceAreas.includes(a)) },
  });
  return reply.send({ success: true, data: await read(id) });
}

/** Página pública: só as modalidades e os horários, sem nada da equipe. */
export async function getPublicServiceAreas(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  if (!z.string().uuid().safeParse(id).success) {
    return reply.status(404).send({ success: false, message: "Salão não encontrado" });
  }
  const [shop, rows] = await requestContext.run({ barbershopId: id }, () =>
    Promise.all([
      prisma.barbershop.findUnique({ where: { id }, select: { serviceAreas: true, active: true } }),
      prisma.areaSchedule.findMany({ where: { barbershopId: id }, orderBy: { dayOfWeek: "asc" } }),
    ])
  );
  const offered = shop?.active ? shop.serviceAreas : [];
  return reply.send({
    success: true,
    data: {
      areas: offered.map((area) => ({
        area,
        schedule: rows
          .filter((r) => r.area === area)
          .map(({ dayOfWeek, isOpen, openTime, closeTime }) => ({ dayOfWeek, isOpen, openTime, closeTime })),
      })),
    },
  });
}
