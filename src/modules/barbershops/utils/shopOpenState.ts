export type ManualShopStatus = "AUTO" | "OPEN" | "CLOSED";
export type OpeningMode = "SCHEDULE" | "MANUAL";

export type ShopOpenReason =
  | "MANUAL_OPEN"
  | "MANUAL_CLOSED"
  | "MANUAL_MODE_NOT_OPENED"
  | "SCHEDULE"
  | "OUTSIDE_HOURS";

export interface ShopOpenState {
  open: boolean;
  reason: ShopOpenReason;
  queueClosed: boolean;
}

export interface WeeklyHours {
  isOpen: boolean;
  openTime: string;
  closeTime: string;
}

export interface ComputeShopOpenStateInput {
  now: Date;
  timeZone: string;
  /** YYYY-MM-DD. Defaults to today in the shop timezone. */
  dateYmd?: string;
  /** When true, ignore clock hours (booking a calendar day). */
  forDateOnly?: boolean;
  manualStatus: ManualShopStatus;
  manualStatusSetAt: Date | null;
  openingMode: OpeningMode;
  queueClosedAt: Date | null;
  weekly?: WeeklyHours | null;
  /**
   * Expediente do dia da semana ANTERIOR ao da data consultada. Necessário para
   * expediente que passa da meia-noite (ex.: quinta 09:00–01:00): a madrugada de
   * sexta ainda pertence ao expediente de quinta.
   */
  previousWeekly?: WeeklyHours | null;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Calendar date (YYYY-MM-DD) in the given IANA timezone. */
export function ymdInTimeZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

/** 0 = Sunday … 6 = Saturday in the given timezone. */
export function weekdayInTimeZone(date: Date, timeZone: string): number {
  const wd = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(date);
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd);
}

export function minutesInTimeZone(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  let hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  if (hour === 24) hour = 0;
  return hour * 60 + minute;
}

export function timeToMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function addDaysYmd(ymd: string, days: number): string {
  const [y, mo, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}


/** Dia da semana anterior (0 = domingo … 6 = sábado). */
export function previousWeekday(dayOfWeek: number): number {
  return (dayOfWeek + 6) % 7;
}

/**
 * Expediente que atravessa a meia-noite: fechamento menor que a abertura
 * (ex.: 09:00–01:00). Fechamento igual à abertura NÃO é válido.
 */
export function isOvernightHours(hours: { openTime: string; closeTime: string }): boolean {
  return timeToMinutes(hours.closeTime) < timeToMinutes(hours.openTime);
}

/**
 * Quantos minutos do dia SEGUINTE ainda pertencem ao expediente deste dia.
 * Ex.: 09:00–01:00 → 60 (a "cauda" vai de 00:00 até 01:00). 0 = sem cauda.
 */
export function overnightTailMinutes(
  hours: { isOpen: boolean; openTime: string; closeTime: string } | null | undefined
): number {
  if (!hours || !hours.isOpen) return 0;
  return isOvernightHours(hours) ? timeToMinutes(hours.closeTime) : 0;
}

export interface TimeWindow {
  /** Minutos desde 00:00 (inclusive). */
  start: number;
  /** Minutos desde 00:00 (exclusive). 1440 = meia-noite. */
  end: number;
}

/**
 * Janelas de atendimento de uma DATA CIVIL: a cauda do expediente de ontem
 * (00:00 → fechamento de ontem) mais o expediente próprio de hoje
 * (abertura → fechamento, ou → 24:00 se o expediente de hoje passa da meia-noite).
 */
export function serviceWindowsForDate(
  today: { isOpen: boolean; openTime: string; closeTime: string } | null | undefined,
  yesterday: { isOpen: boolean; openTime: string; closeTime: string } | null | undefined
): TimeWindow[] {
  const windows: TimeWindow[] = [];
  const tail = overnightTailMinutes(yesterday);
  if (tail > 0) windows.push({ start: 0, end: tail });
  if (today && today.isOpen) {
    const open = timeToMinutes(today.openTime || "00:00");
    const close = timeToMinutes(today.closeTime || "23:59");
    windows.push({ start: open, end: close < open ? 24 * 60 : close });
  }
  return windows;
}

function effectiveManualStatus(input: ComputeShopOpenStateInput, todayYmd: string): ManualShopStatus {
  if (input.manualStatus !== "OPEN") return input.manualStatus;
  if (!input.manualStatusSetAt) return "AUTO";
  return ymdInTimeZone(input.manualStatusSetAt, input.timeZone) === todayYmd ? "OPEN" : "AUTO";
}

function hoursFrom(source: WeeklyHours | null | undefined): WeeklyHours | null {
  if (!source) return null;
  if (!source.isOpen) return { isOpen: false, openTime: "00:00", closeTime: "00:00" };
  return {
    isOpen: true,
    openTime: source.openTime || "00:00",
    closeTime: source.closeTime || "23:59",
  };
}

/**
 * Decides if the shop is operating on a given calendar date (or right now).
 * Manual OPEN/CLOSED only apply to *today* in the shop timezone.
 * Future dates follow weekly hours.
 */
export function computeShopOpenState(input: ComputeShopOpenStateInput): ShopOpenState {
  const todayYmd = ymdInTimeZone(input.now, input.timeZone);
  const targetYmd = input.dateYmd ?? todayYmd;
  const isToday = targetYmd === todayYmd;
  const status = effectiveManualStatus(input, todayYmd);
  const queueClosed = Boolean(
    input.queueClosedAt && ymdInTimeZone(input.queueClosedAt, input.timeZone) === todayYmd
  );

  if (isToday && status === "CLOSED") {
    return { open: false, reason: "MANUAL_CLOSED", queueClosed };
  }
  if (isToday && status === "OPEN") {
    return { open: true, reason: "MANUAL_OPEN", queueClosed };
  }

  if (isToday && input.openingMode === "MANUAL") {
    return { open: false, reason: "MANUAL_MODE_NOT_OPENED", queueClosed };
  }

  const hours = hoursFrom(input.weekly);
  const tailMinutes = overnightTailMinutes(hoursFrom(input.previousWeekly));
  const todayOpen = Boolean(hours && hours.isOpen);

  // Dia sem expediente próprio e sem madrugada herdada do dia anterior.
  if (!todayOpen && tailMinutes === 0) {
    return { open: false, reason: "SCHEDULE", queueClosed };
  }

  if (!input.forDateOnly && isToday) {
    const nowMin = minutesInTimeZone(input.now, input.timeZone);
    const inTail = nowMin < tailMinutes;
    let inToday = false;
    if (hours && hours.isOpen) {
      const openMin = timeToMinutes(hours.openTime);
      const closeMin = timeToMinutes(hours.closeTime);
      inToday =
        closeMin < openMin
          ? nowMin >= openMin // expediente passa da meia-noite: vai até 24:00 hoje
          : nowMin >= openMin && nowMin < closeMin;
    }
    if (!inTail && !inToday) {
      return { open: false, reason: todayOpen ? "OUTSIDE_HOURS" : "SCHEDULE", queueClosed };
    }
  }

  return { open: true, reason: "SCHEDULE", queueClosed };
}
