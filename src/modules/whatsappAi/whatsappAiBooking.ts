/**
 * Agendamento guiado pelo WhatsApp: para quem → serviço → dia → horário → confirmação.
 *
 * Cria o agendamento de verdade, com o mesmo caso de uso da página pública.
 * Para criança ou outro adulto, o agendamento fica ligado ao responsável.
 */
import { prisma } from "@/libs/prismaClient";
import { requestContext } from "@/shared/infra/http/requestContext";
import { getModuleLogger } from "@/shared/utils/logger";
import { AppointmentRepository } from "@/modules/appointments/infra/repositories/AppointmentRepository";
import { CreatePublicAppointmentUseCase } from "@/modules/appointments/useCases/appointmentCreation";
import { GetAvailableSlotsUseCase } from "@/modules/appointments/useCases/appointmentQueries";
import { assertOperationEnabled } from "@/shared/utils/assertOperationEnabled";
import { salonClientWhatsappKey } from "@/modules/clients/utils/ensureSalonClient";
import { normalizeAiText } from "./whatsappAiIntent";

const logger = getModuleLogger("whatsapp-ai:booking");

/** Segmentos que exigem pet, veículo ou processo continuam com atendente. */
const SEGMENTS_WITHOUT_GUIDED_BOOKING = new Set([
  "PETSHOP",
  "VETERINARY",
  "CAR_WASH",
  "AUTO_REPAIR",
  "LAW_FIRM",
  "TECH_SUPPORT",
  "HOME_SERVICES",
]);

const MAX_DAYS_AHEAD = 60;
const MAX_SLOTS_LISTED = 12;

export type BookingStep =
  | "who"
  | "responsibleName"
  | "name"
  | "phone"
  | "service"
  | "date"
  | "time"
  | "confirm";

export type AiBooking = {
  barbershopId: string;
  salonName: string;
  timezone: string;
  step: BookingStep;
  forWho?: "self" | "child" | "adult";
  responsibleName?: string;
  name?: string;
  /** Telefone próprio do outro adulto (opcional). */
  phone?: string;
  services?: { id: string; name: string }[];
  serviceId?: string;
  serviceName?: string;
  date?: string;
  slots?: string[];
  time?: string;
};

export type BookingGateway = {
  /** false quando o salão não trabalha com hora marcada. */
  isBookingEnabled(barbershopId: string): Promise<boolean>;
  findClientName(barbershopId: string, phone: string): Promise<string | null>;
  listServices(barbershopId: string): Promise<{ id: string; name: string }[]>;
  listSlots(barbershopId: string, serviceId: string, date: string): Promise<string[]>;
  create(input: {
    barbershopId: string;
    serviceId: string;
    customerName: string;
    whatsapp: string;
    responsibleName: string | null;
    responsibleWhatsapp: string | null;
    date: string;
    time: string;
  }): Promise<void>;
};

export type BookingReply = { reply: string; booking: AiBooking | null };

export const prismaBookingGateway: BookingGateway = {
  async isBookingEnabled(barbershopId) {
    try {
      await assertOperationEnabled(barbershopId, "appointments");
      return true;
    } catch {
      return false;
    }
  },
  async findClientName(barbershopId, phone) {
    const key = salonClientWhatsappKey(phone);
    if (!key) return null;
    const client = await prisma.salonClient.findFirst({
      where: { barbershopId, normalizedWhatsapp: key },
      select: { name: true },
    });
    return client?.name ?? null;
  },
  listServices(barbershopId) {
    return prisma.service.findMany({
      where: { barbershopId, active: true, publicBookable: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
      take: 20,
    });
  },
  async listSlots(barbershopId, serviceId, date) {
    const slots = await requestContext.run({ barbershopId }, () =>
      new GetAvailableSlotsUseCase().execute(barbershopId, serviceId, date)
    );
    return slots.map((slot) => slot.time);
  },
  async create(input) {
    await requestContext.run({ barbershopId: input.barbershopId }, () =>
      new CreatePublicAppointmentUseCase(new AppointmentRepository()).execute(input)
    );
  },
};

export function supportsGuidedBooking(segment: string): boolean {
  return !SEGMENTS_WITHOUT_GUIDED_BOOKING.has(segment);
}

const WHO_QUESTION =
  "Para quem é o horário?\n\n1. Para mim\n2. Para uma criança\n3. Para outro adulto\n\nResponda com o número. Para desistir, envie *sair*.";

export function startBooking(salon: {
  id: string;
  name: string;
  timezone: string;
}): BookingReply {
  return {
    reply: `Vamos agendar! 😊\n\n${WHO_QUESTION}`,
    booking: { barbershopId: salon.id, salonName: salon.name, timezone: salon.timezone, step: "who" },
  };
}

function cleanName(text: string): string | null {
  const name = text.replace(/\s+/g, " ").trim();
  return name.length >= 2 && name.length <= 100 && /\p{L}{2}/u.test(name) ? name : null;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** "hoje", "amanhã", "20/12" ou "20/12/2026" no fuso do salão. */
export function parseBookingDate(text: string, timezone: string, now: Date): string | null {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(now);
  const base = new Date(`${today}T00:00:00Z`);
  const limit = new Date(base);
  limit.setUTCDate(limit.getUTCDate() + MAX_DAYS_AHEAD);
  const value = normalizeAiText(text);

  if (value === "hoje") return today;
  if (value === "amanha") {
    base.setUTCDate(base.getUTCDate() + 1);
    return isoDate(base);
  }

  const match = text.trim().match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?$/);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  let year = match[3] ? Number(match[3]) : base.getUTCFullYear();
  let date = new Date(Date.UTC(year, month - 1, day));
  // Sem ano e já passou: é do ano que vem (ex.: "05/01" dito em dezembro).
  if (!match[3] && date < base) date = new Date(Date.UTC(++year, month - 1, day));
  if (date.getUTCDate() !== day || date.getUTCMonth() !== month - 1) return null;
  return date >= base && date <= limit ? isoDate(date) : null;
}

const brDate = (date: string) => date.split("-").reverse().join("/");

function pickByNumber<T>(text: string, items: T[]): T | undefined {
  return /^\d{1,2}$/.test(text.trim()) ? items[Number(text.trim()) - 1] : undefined;
}

async function askService(booking: AiBooking, gateway: BookingGateway): Promise<BookingReply> {
  const services = await gateway.listServices(booking.barbershopId);
  if (!services.length) {
    return { reply: "Ainda não há serviços para agendar por aqui. Um atendente vai te ajudar.", booking: null };
  }
  const list = services.map((service, i) => `${i + 1}. ${service.name}`).join("\n");
  return {
    reply: `Qual serviço?\n\n${list}\n\nResponda com o número.`,
    booking: { ...booking, step: "service", services },
  };
}

async function askTime(booking: AiBooking, date: string, gateway: BookingGateway): Promise<BookingReply> {
  let slots: string[];
  try {
    slots = await gateway.listSlots(booking.barbershopId, booking.serviceId!, date);
  } catch (err) {
    logger.warn({ err, barbershopId: booking.barbershopId }, "Horários indisponíveis no WhatsApp");
    return { reply: "Não consegui ver os horários agora. Um atendente vai te ajudar.", booking: null };
  }
  if (!slots.length) {
    return { reply: `Não há horário livre em ${brDate(date)}. Qual outro dia?`, booking: { ...booking, step: "date" } };
  }
  const listed = slots.slice(0, MAX_SLOTS_LISTED).map((time, i) => `${i + 1}. ${time}`).join("\n");
  const more = slots.length > MAX_SLOTS_LISTED ? `\n\nHá outros até ${slots[slots.length - 1]}; pode digitar, como 16:30.` : "";
  return {
    reply: `Horários livres em ${brDate(date)}:\n\n${listed}${more}\n\nResponda com o número ou o horário.`,
    booking: { ...booking, step: "time", date, slots },
  };
}

export async function advanceBooking(
  booking: AiBooking,
  text: string,
  phone: string,
  gateway: BookingGateway = prismaBookingGateway,
  now: Date = new Date()
): Promise<BookingReply> {
  const value = normalizeAiText(text);
  if (["sair", "desistir", "parar", "atendente"].includes(value)) {
    return {
      reply: `Tudo bem, não marquei nada. Um atendente do ${booking.salonName} pode te ajudar por aqui.`,
      booking: null,
    };
  }
  const repeat = (reply: string): BookingReply => ({ reply, booking });

  switch (booking.step) {
    case "who": {
      const forWho =
        value === "1" || value === "para mim" ? "self"
          : value === "2" || value.includes("crianca") ? "child"
            : value === "3" || value.includes("adulto") ? "adult"
              : null;
      if (!forWho) return repeat(WHO_QUESTION);
      const known = await gateway.findClientName(booking.barbershopId, phone);
      if (forWho === "self") {
        return known
          ? askService({ ...booking, forWho, name: known }, gateway)
          : { reply: "Qual é o seu nome?", booking: { ...booking, forWho, step: "name" } };
      }
      if (!known) {
        return { reply: "Primeiro, qual é o *seu* nome (responsável)?", booking: { ...booking, forWho, step: "responsibleName" } };
      }
      return {
        reply: forWho === "child" ? "Qual é o nome da criança?" : "Qual é o nome da pessoa?",
        booking: { ...booking, forWho, responsibleName: known, step: "name" },
      };
    }
    case "responsibleName": {
      const responsibleName = cleanName(text);
      if (!responsibleName) return repeat("Não entendi. Qual é o seu nome?");
      return {
        reply: booking.forWho === "child" ? "Qual é o nome da criança?" : "Qual é o nome da pessoa?",
        booking: { ...booking, responsibleName, step: "name" },
      };
    }
    case "name": {
      const name = cleanName(text);
      if (!name) return repeat("Não entendi o nome. Pode escrever de novo?");
      if (booking.forWho === "adult") {
        return {
          reply: `Qual é o WhatsApp de ${name}, com DDD? Se não quiser informar, envie *pular*.`,
          booking: { ...booking, name, step: "phone" },
        };
      }
      return askService({ ...booking, name }, gateway);
    }
    case "phone": {
      if (value === "pular") return askService(booking, gateway);
      const own = salonClientWhatsappKey(text);
      if (!own) return repeat("Número inválido. Envie com DDD (ex.: 11 98888-7777) ou *pular*.");
      return askService({ ...booking, phone: own }, gateway);
    }
    case "service": {
      const service = pickByNumber(text, booking.services ?? []);
      if (!service) return repeat("Responda com o número do serviço da lista.");
      return {
        reply: "Para qual dia? Envie *hoje*, *amanhã* ou a data (ex.: 20/12).",
        booking: { ...booking, serviceId: service.id, serviceName: service.name, step: "date" },
      };
    }
    case "date": {
      const date = parseBookingDate(text, booking.timezone, now);
      if (!date) return repeat(`Data inválida. Envie *hoje*, *amanhã* ou algo como 20/12 (até ${MAX_DAYS_AHEAD} dias).`);
      return askTime(booking, date, gateway);
    }
    case "time": {
      const typed = text.trim().match(/^(\d{1,2})[:h](\d{2})?$/i);
      const time = typed
        ? booking.slots?.find((slot) => slot === `${typed[1].padStart(2, "0")}:${typed[2] ?? "00"}`)
        : pickByNumber(text, (booking.slots ?? []).slice(0, MAX_SLOTS_LISTED));
      if (!time) return repeat("Esse horário não está livre. Escolha um número da lista ou outro horário.");
      const who =
        booking.forWho === "self"
          ? booking.name
          : `${booking.name} (dependente de ${booking.responsibleName})`;
      return {
        reply: `Confira:\n\n👤 ${who}\n✂️ ${booking.serviceName}\n📅 ${brDate(booking.date!)} às ${time}\n\nConfirma? *sim* ou *não*.`,
        booking: { ...booking, time, step: "confirm" },
      };
    }
    case "confirm": {
      if (["nao", "n"].includes(value)) {
        return { reply: "Sem problema, não marquei nada. É só chamar quando quiser.", booking: null };
      }
      if (!["sim", "s", "confirmo", "ok"].includes(value)) return repeat("Responda *sim* para confirmar ou *não* para desistir.");
      const contact = salonClientWhatsappKey(phone);
      if (!contact) return { reply: "Não consegui usar este número. Um atendente vai te ajudar.", booking: null };
      const dependent = booking.forWho !== "self";
      try {
        await gateway.create({
          barbershopId: booking.barbershopId,
          serviceId: booking.serviceId!,
          customerName: booking.name!,
          whatsapp: booking.phone ?? contact,
          responsibleName: dependent ? booking.responsibleName! : null,
          responsibleWhatsapp: dependent ? contact : null,
          date: booking.date!,
          time: booking.time!,
        });
      } catch (err) {
        logger.warn({ err, barbershopId: booking.barbershopId }, "Agendamento pelo WhatsApp não concluído");
        const retry = await askTime(booking, booking.date!, gateway);
        return { ...retry, reply: `Não consegui reservar ${booking.time}.\n\n${retry.reply}` };
      }
      return {
        reply: `Agendado! ✅\n\n${booking.name}, ${brDate(booking.date!)} às ${booking.time} no ${booking.salonName}.`,
        booking: null,
      };
    }
  }
}