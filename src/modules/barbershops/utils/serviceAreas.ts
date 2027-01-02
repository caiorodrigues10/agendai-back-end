import { z } from "zod";
import { previousWeekday, serviceWindowsForDate } from "./shopOpenState";

export const SERVICE_AREAS = ["HAIR", "NAILS", "LASH"] as const;
export type ServiceAreaKey = (typeof SERVICE_AREAS)[number];

export const SERVICE_AREA_LABELS: Record<ServiceAreaKey, string> = {
  HAIR: "Cabelo",
  NAILS: "Manicure e pedicure",
  LASH: "Cílios e sobrancelha",
};

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const day = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  isOpen: z.boolean(),
  openTime: time,
  closeTime: time,
});
export type AreaDay = z.infer<typeof day>;

export const serviceAreasSchema = z.object({
  staff: z
    .array(z.object({ id: z.string().uuid(), areas: z.array(z.enum(SERVICE_AREAS)).max(3) }))
    .max(200)
    .optional(),
  areas: z
    .array(
      z.object({
        area: z.enum(SERVICE_AREAS),
        schedule: z
          .array(day)
          .length(7)
          .refine((days) => new Set(days.map((d) => d.dayOfWeek)).size === 7, "Dias repetidos"),
      })
    )
    .min(1)
    .max(3)
    .refine((list) => new Set(list.map((a) => a.area)).size === list.length, "Modalidade repetida"),
});
export type ServiceAreasInput = z.infer<typeof serviceAreasSchema>;

const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const clock = (value: number) =>
  `${String(Math.floor(value / 60) % 24).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;

/** Horário geral do salão: aberto sempre que alguma modalidade estiver aberta. */
export function unionWeek(areas: ServiceAreasInput["areas"]): AreaDay[] {
  return Array.from({ length: 7 }, (_, dayOfWeek) => {
    const open = areas
      .map((a) => a.schedule.find((d) => d.dayOfWeek === dayOfWeek))
      .filter((d): d is AreaDay => Boolean(d?.isOpen));
    if (!open.length) return { dayOfWeek, isOpen: false, openTime: "00:00", closeTime: "00:00" };
    const start = Math.min(...open.map((d) => minutes(d.openTime)));
    const end = Math.max(
      ...open.map((d) => {
        const close = minutes(d.closeTime);
        return close < minutes(d.openTime) ? close + 1440 : close;
      })
    );
    return { dayOfWeek, isOpen: true, openTime: clock(start), closeTime: clock(end) };
  });
}

/** O atendimento cabe no horário da modalidade? Sem horário cadastrado, não restringe. */
export function fitsAreaHours(
  rows: AreaDay[],
  dayOfWeek: number,
  start: number,
  duration: number
): boolean {
  if (!rows.length) return true;
  const windows = serviceWindowsForDate(
    rows.find((r) => r.dayOfWeek === dayOfWeek),
    rows.find((r) => r.dayOfWeek === previousWeekday(dayOfWeek))
  );
  return windows.some((w) => start >= w.start && start + duration <= w.end);
}

/** Profissional sem marcação atende tudo. */
export function attendsAreas(
  memberAreas: readonly string[] | null | undefined,
  areas: ReadonlyArray<string | null | undefined>
): boolean {
  if (!memberAreas?.length) return true;
  return areas.every((area) => !area || memberAreas.includes(area));
}

/** Filtro Prisma dos profissionais que atendem todas as modalidades pedidas. */
export function staffAreaWhere(areas: ReadonlyArray<ServiceAreaKey | null | undefined>) {
  const wanted = [...new Set(areas.filter((a): a is ServiceAreaKey => Boolean(a)))];
  if (!wanted.length) return {};
  return { OR: [{ serviceAreas: { isEmpty: true } }, { serviceAreas: { hasEvery: wanted } }] };
}
