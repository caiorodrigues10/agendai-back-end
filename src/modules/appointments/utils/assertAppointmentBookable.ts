import { occupiedMinutes, OCCUPANCY_SELECT } from "@/modules/appointments/utils/occupiedMinutes";
import { prisma, type AppTx } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { assertPublicShopOperationalAccess } from "@/shared/utils/assertPublicShopOperationalAccess";
import {
  overnightTailMinutes,
  previousWeekday,
  serviceWindowsForDate,
} from "@/modules/barbershops/utils/shopOpenState";
import { attendsAreas, fitsAreaHours, staffAreaWhere } from "@/modules/barbershops/utils/serviceAreas";
import type { ICreateAppointmentDTO } from "../dtos/IAppointmentDTO";
import {
  shopDateTimeInstant,
  DEFAULT_SHOP_TIMEZONE,
} from "@/modules/financial/ledger/shopTime";

import {
  CALENDAR_BLOCK_SELECT,
  calendarBlockWhere,
  expandCalendarBlocks,
} from "./calendarBlocks";

type DbClient = AppTx;

function timeToMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

function overlaps(
  startA: number,
  durationA: number,
  startB: number,
  durationB: number
): boolean {
  const endA = startA + durationA;
  const endB = startB + durationB;
  return startA < endB && startB < endA;
}

export async function countEligibleStaff(
  barbershopId: string,
  db: DbClient = prisma
): Promise<number> {
  return db.user.count({
    where: {
      barbershopId,
      active: true,
      role: { in: ["OWNER", "EMPLOYEE"] },
    },
  });
}

/**
 * Valida integridade de booking (público ou staff) e retorna duração do serviço.
 * Preferir chamar dentro de `prisma.$transaction`.
 *
 * Quando `comboId` vem preenchido, a duração é a do **combo** (soma das
 * durações dos serviços) e o profissional precisa atender a todos os serviços
 * dele (todos os profissionais, salvo restrição do combo).
 */
export async function assertAppointmentBookable(
  data: ICreateAppointmentDTO,
  db: DbClient = prisma,
  options?: { excludeAppointmentId?: string; bookedComboId?: string }
): Promise<{ durationMinutes: number }> {
  await assertPublicShopOperationalAccess(data.barbershopId);

  const dateYmd =
    typeof data.date === "string"
      ? String(data.date).slice(0, 10)
      : new Date(data.date).toISOString().slice(0, 10);
  const { getShopOpenState } = await import("@/modules/barbershops/utils/getShopOpenState");
  const dayState = await getShopOpenState(data.barbershopId, {
    dateYmd,
    forDateOnly: true,
  });
  if (!dayState.open) {
    throw new AppError("Estabelecimento fechado neste dia", 400);
  }

  // ─── Combo (opcional) ────────────────────────────────────────────────────
  let durationMinutes = 0;
  let comboEligibleStaffIds: string[] | null = null;
  let comboServiceIds: string[] = [];

  if (data.comboId) {
    const { resolveComboBooking } = await import("./resolveComboBooking");
    const tzRow = await db.barbershop.findUnique({
      where: { id: data.barbershopId },
      select: { timezone: true },
    });
    const at =
      shopDateTimeInstant(dateYmd, data.time, tzRow?.timezone || DEFAULT_SHOP_TIMEZONE) ??
      new Date(`${dateYmd}T${data.time}:00-03:00`);
    const combo = await resolveComboBooking(db, data.barbershopId, data.comboId, at);
    durationMinutes = combo.durationMinutes;
    comboEligibleStaffIds = combo.eligibleStaffIds;
    comboServiceIds = combo.services.map((service) => service.id);

    // Serviço interno (audiência, diligência, despacho) não é agendável pelo
    // cliente: o portal público recusa a reserva.
    if (data.source === "PUBLIC") {
      const publicServices = await db.service.findMany({
        where: { id: { in: comboServiceIds }, barbershopId: data.barbershopId },
        select: { id: true, publicBookable: true },
      });
      const blocked = publicServices.find((service) => !service.publicBookable);
      if (blocked) {
        throw new AppError(
          "Este atendimento não é disponível para agendamento público",
          400,
          undefined,
          "SERVICE_NOT_PUBLICLY_BOOKABLE"
        );
      }
    }
  }

  // Remarcação de combo: vale a duração e as modalidades do combo inteiro.
  if (!data.comboId && options?.bookedComboId) {
    const { loadBookedCombo } = await import("./resolveComboBooking");
    const booked = await loadBookedCombo(db, data.barbershopId, options.bookedComboId);
    if (booked) {
      durationMinutes = booked.durationMinutes;
      comboEligibleStaffIds = booked.eligibleStaffIds;
      comboServiceIds = booked.serviceIds;
    }
  }
  const isCombo = Boolean(data.comboId) || comboServiceIds.length > 0;

  const service = isCombo
    ? null
    : await db.service.findFirst({
        where: {
          id: data.serviceId,
          barbershopId: data.barbershopId,
          active: true,
        },
        select: { id: true, avgTimeMinutes: true, publicBookable: true, area: true },
      });
  if (!isCombo && !service) {
    throw new AppError("Serviço inválido para este estabelecimento", 400);
  }

  // Serviço interno (audiência, diligência, despacho) não é agendável pelo
  // cliente: o portal público recusa a reserva.
  if (data.source === "PUBLIC" && service && !service.publicBookable) {
    throw new AppError(
      "Este atendimento não é disponível para agendamento público",
      400,
      undefined,
      "SERVICE_NOT_PUBLICLY_BOOKABLE"
    );
  }

  if (!isCombo && service) {
    durationMinutes = service.avgTimeMinutes;
  }

  // Adicionais ocupam a agenda: os escolhidos agora ou, na remarcação, os já gravados.
  if (data.addonIds?.length) {
    if (isCombo || !data.serviceId) {
      throw new AppError("Adicionais valem só para serviço avulso", 400);
    }
    const { loadAddonSelection } = await import("./addonSelection");
    const picked = await loadAddonSelection(
      db, data.barbershopId, data.serviceId, data.addonIds, data.source === "PUBLIC"
    );
    durationMinutes += picked.reduce((total, addon) => total + addon.durationMinutes, 0);
  } else if (options?.excludeAppointmentId) {
    const saved = await db.appointmentAddon?.findMany({
      where: { barbershopId: data.barbershopId, appointmentId: options.excludeAppointmentId },
      select: { durationMinutes: true, quantity: true },
    });
    durationMinutes += (saved ?? []).reduce((total, a) => total + a.durationMinutes * a.quantity, 0);
  }

  if (data.staffId) {
    const staff = await db.user.findFirst({
      where: {
        id: data.staffId,
        barbershopId: data.barbershopId,
        active: true,
        role: { in: ["OWNER", "EMPLOYEE"] },
      },
      select: { id: true },
    });
    if (!staff) {
      throw new AppError(
        "Profissional inválido para este estabelecimento",
        400
      );
    }
    // Combo: todos os profissionais do salão atendem o combo. Só há restrição
    // quando o dono limitou explicitamente os profissionais do combo.
    if (
      comboEligibleStaffIds &&
      comboEligibleStaffIds.length > 0 &&
      !comboEligibleStaffIds.includes(data.staffId)
    ) {
      throw new AppError(
        "O profissional escolhido não atende este combo",
        400,
        undefined,
        "COMBO_STAFF_NOT_ELIGIBLE"
      );
    }
  } else {
    const eligible = await countEligibleStaff(data.barbershopId, db);
    if (eligible === 0) {
      throw new AppError(
        "Nenhum profissional disponível neste estabelecimento",
        409
      );
    }
  }

  const day = new Date(`${dateYmd}T00:00:00.000Z`);
  const dayOfWeek = day.getUTCDay();
  const schedule = await db.schedule.findUnique({
    where: {
      barbershopId_dayOfWeek: {
        barbershopId: data.barbershopId,
        dayOfWeek,
      },
    },
  });

  const hours = schedule;
  // Expediente que passa da meia-noite (ex.: 09:00–01:00): a madrugada da data
  // civil seguinte ainda pertence ao expediente do dia anterior.
  const previousSchedule = await db.schedule.findUnique({
    where: {
      barbershopId_dayOfWeek: {
        barbershopId: data.barbershopId,
        dayOfWeek: previousWeekday(dayOfWeek),
      },
    },
  });
  const hasOvernightTail = overnightTailMinutes(previousSchedule) > 0;

  if (hours || hasOvernightTail) {
    const windows = serviceWindowsForDate(hours, previousSchedule);
    if (windows.length === 0) {
      throw new AppError("Estabelecimento fechado neste dia", 400);
    }
    const slot = timeToMinutes(data.time);
    const ends = slot + durationMinutes;
    if (!windows.some((window) => slot >= window.start && ends <= window.end)) {
      throw new AppError("Horário fora da agenda do estabelecimento", 400);
    }
  }

  // Horário da modalidade (combo: todas as modalidades dos serviços dele).
  const areas = isCombo
    ? (
        await db.service.findMany({
          where: { id: { in: comboServiceIds }, barbershopId: data.barbershopId },
          select: { area: true },
        })
      ).map((row) => row.area)
    : [service?.area];
  // Profissionais que atendem a modalidade.
  if (areas.some(Boolean)) {
    if (data.staffId) {
      const member = await db.user.findFirst({
        where: { id: data.staffId, barbershopId: data.barbershopId },
        select: { serviceAreas: true },
      });
      if (!attendsAreas(member?.serviceAreas, areas)) {
        throw new AppError("O profissional escolhido não atende esta modalidade", 400);
      }
    }
  }
  const areaStaffIds =
    !data.staffId && areas.some(Boolean)
      ? (
          await db.user.findMany({
            where: {
              barbershopId: data.barbershopId,
              active: true,
              role: { in: ["OWNER", "EMPLOYEE"] },
              ...staffAreaWhere(areas),
            },
            select: { id: true },
          })
        ).map((member) => member.id)
      : null;
  if (areaStaffIds && !areaStaffIds.length) {
    throw new AppError("Nenhum profissional atende esta modalidade", 409);
  }
  for (const area of new Set(areas)) {
    if (!area) continue;
    const rows = await db.areaSchedule.findMany({
      where: { barbershopId: data.barbershopId, area },
    });
    if (!fitsAreaHours(rows, dayOfWeek, timeToMinutes(data.time), durationMinutes)) {
      throw new AppError("Horário fora do atendimento desta modalidade", 400);
    }
  }

  // Bloqueio de agenda vale na gravação, não só na lista de horários.
  // Janela larga primeiro; o fuso do salão só é consultado se houver bloqueio.
  const windowStart = new Date(day.getTime() - 86_400_000);
  const windowEnd = new Date(day.getTime() + 2 * 86_400_000);
  const nearby = await db.calendarBlock.findMany({
    where: {
      barbershopId: data.barbershopId,
      ...calendarBlockWhere(windowStart, windowEnd),
    },
    select: CALENDAR_BLOCK_SELECT,
  });
  const blockedStaff = new Set<string>();
  if (nearby.length) {
    const shopRow = await db.barbershop.findUnique({
      where: { id: data.barbershopId },
      select: { timezone: true },
    });
    const timezone = shopRow?.timezone || DEFAULT_SHOP_TIMEZONE;
    const startsAt =
      shopDateTimeInstant(dateYmd, data.time, timezone) ??
      new Date(`${dateYmd}T${data.time}:00-03:00`);
    const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000);
    let wholeShop = false;
    for (const block of expandCalendarBlocks(nearby, windowStart, windowEnd, timezone)) {
      if (block.startAt >= endsAt || block.endAt <= startsAt) continue;
      if (block.staffId) blockedStaff.add(block.staffId);
      else wholeShop = true;
    }
    if (wholeShop || (data.staffId && blockedStaff.has(data.staffId))) {
      throw new AppError("Horário bloqueado na agenda", 409);
    }
  }

  const next = new Date(day);
  next.setUTCDate(next.getUTCDate() + 1);

  const existing = await db.appointment.findMany({
    where: {
      barbershopId: data.barbershopId,
      status: "CONFIRMED",
      date: { gte: day, lt: next },
      ...(options?.excludeAppointmentId ? { id: { not: options.excludeAppointmentId } } : {}),
    },
    select: {
      time: true,
      staffId: true,
      ...OCCUPANCY_SELECT,
    },
  });

  const requestStart = timeToMinutes(data.time);
  const requestDuration = durationMinutes;

  const overlapping = existing.filter((a) =>
    overlaps(
      requestStart,
      requestDuration,
      timeToMinutes(a.time),
      occupiedMinutes(a)
    )
  );

  if (data.staffId) {
    const blocksStaff = overlapping.some(
      (a: { staffId: string | null }) => !a.staffId || a.staffId === data.staffId
    );
    if (blocksStaff) {
      console.warn(
        JSON.stringify({
          event: "appointment_conflict",
          barbershopId: data.barbershopId,
          staffId: data.staffId,
          date: data.date,
          time: data.time,
        })
      );
      throw new AppError("Horário indisponível para este profissional", 409);
    }
  } else {
    const eligible = areaStaffIds?.length ?? (await countEligibleStaff(data.barbershopId, db));
    // Quem está de folga/bloqueado conta como ocupado, junto com quem já tem cliente.
    const busyStaff = new Set<string>(blockedStaff);
    let nullStaffBookings = 0;
    for (const a of overlapping) {
      if (a.staffId) busyStaff.add(a.staffId);
      else nullStaffBookings += 1;
    }
    const busyEligible = areaStaffIds
      ? areaStaffIds.filter((id) => busyStaff.has(id)).length
      : busyStaff.size;
    const busyCount = Math.min(eligible, busyEligible + nullStaffBookings);
    if (busyCount >= eligible) {
      console.warn(
        JSON.stringify({
          event: "appointment_conflict",
          barbershopId: data.barbershopId,
          mode: "any_staff",
          date: data.date,
          time: data.time,
          eligible,
          busyCount,
        })
      );
      throw new AppError(
        "Horário indisponível (todos os profissionais ocupados)",
        409
      );
    }
  }

  return { durationMinutes };
}
