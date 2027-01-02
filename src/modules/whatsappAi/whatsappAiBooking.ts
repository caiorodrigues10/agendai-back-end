/**
 * Agendamento guiado pelo WhatsApp: para quem → serviço → profissional → adicionais → dia → horário → confirmação.
 *
 * Cria o agendamento de verdade, com o mesmo caso de uso da página pública.
 * Para criança ou outro adulto, o agendamento fica ligado ao responsável.
 */
import { AppError } from "@/shared/errors/AppError";
import { resolveListChoice } from "../whatsappOwnerBot/listChoice";
import {
  formatPrice,
  numbered,
  serviceCategories,
  serviceLines,
  servicesOfCategory,
  type MenuService,
} from "../whatsappOwnerBot/serviceMenu";
import { prisma } from "@/libs/prismaClient";
import { requestContext } from "@/shared/infra/http/requestContext";
import { getModuleLogger } from "@/shared/utils/logger";
import { appointmentQueriesRepository } from "@/modules/appointments/infra/persistence/appointmentQueriesRepository";
import { AppointmentRepository } from "@/modules/appointments/infra/repositories/AppointmentRepository";
import { CreatePublicAppointmentUseCase } from "@/modules/appointments/useCases/appointmentCreation";
import { GetAvailableSlotsUseCase } from "@/modules/appointments/useCases/appointmentQueries";
import { assertOperationEnabled } from "@/shared/utils/assertOperationEnabled";
import { salonClientWhatsappKey } from "@/modules/clients/utils/ensureSalonClient";
import { normalizeAiText } from "./whatsappAiIntent";
import { advanceManage, type ManageAction, type ManagedAppointment } from "./whatsappAiManage";
import { listPublicStaffRepository } from "@/modules/barbershops/infra/persistence/listPublicStaffRepository";
import { PublicAppointmentManagementUseCase } from "@/modules/appointments/useCases/publicManagement/PublicAppointmentManagementUseCase";
import { attendsAreas, SERVICE_AREA_LABELS } from "@/modules/barbershops/utils/serviceAreas";
import { createPublicAppointmentToken } from "@/modules/appointments/services/publicAppointmentToken";
import {
  getClientChangePolicy,
  type ClientChangePolicy,
} from "@/modules/appointments/services/clientChangePolicy";
import { getShopToday } from "@/modules/products/utils/productExpiration";
import { aiPhoneCandidates } from "./whatsappAiPhone";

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
const MAX_SERVICES_PER_BOOKING = 4;

export type BookingStep =
  | "who"
  | "responsibleName"
  | "name"
  | "phone"
  | "service"
  | "staff"
  | "addons"
  | "date"
  | "time"
  | "photo"
  | "confirm"
  | "manageList"
  | "manageDate"
  | "manageTime"
  | "manageConfirm"
  | "manageBlocked";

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
  services?: BookingService[];
  /** Tipo escolhido no menu. */
  category?: string;
  /** Serviços escolhidos, na ordem em que serão atendidos. */
  cart?: BookingService[];
  /** Para cada início possível, o horário de cada serviço. */
  plans?: Record<string, string[]>;
  photo?: { imageId: string; uploadSessionId: string };
  date?: string;
  slots?: string[];
  time?: string;
  /** Profissionais mostrados ao cliente. */
  staffOptions?: BookingStaff[];
  /** Profissional escolhido; ausente = sem preferência. */
  staff?: BookingStaff;
  /** Adicionais mostrados ao cliente. */
  addonOptions?: BookingAddon[];
  manageAction?: ManageAction;
  appointments?: ManagedAppointment[];
  target?: ManagedAppointment;
};

export type BookingStaff = { id: string; name: string };

export type BookingAddon = {
  serviceId: string;
  addonId: string;
  name: string;
  unitPrice: number;
  durationMinutes: number;
};

export type BookingService = MenuService & { durationMinutes?: number; addons?: BookingAddon[] };

export type BookingImage = { messageId: string; remoteJid?: string; instanceName?: string };

export type BookingGateway = {
  /** Ausente = o cliente pode cancelar e remarcar. */
  changePolicy?(barbershopId: string): Promise<ClientChangePolicy>;
  /** Se o salão/segmento aceita foto de referência. */
  acceptsPhoto?(barbershopId: string): Promise<boolean>;
  uploadPhoto?(
    barbershopId: string,
    phone: string,
    image: BookingImage
  ): Promise<{ imageId: string; uploadSessionId: string }>;
  /** false quando o salão não trabalha com hora marcada. */
  isBookingEnabled(barbershopId: string): Promise<boolean>;
  findClientName(barbershopId: string, phone: string): Promise<string | null>;
  listServices(barbershopId: string): Promise<BookingService[]>;
  listSlots(
    barbershopId: string,
    serviceId: string,
    date: string,
    staffId?: string,
    excludeAppointmentId?: string,
    addonIds?: string[]
  ): Promise<string[]>;
  listAddons?(barbershopId: string, serviceIds: string[]): Promise<BookingAddon[]>;
  listStaff?(barbershopId: string, serviceIds?: string[]): Promise<BookingStaff[]>;
  /** Próximos horários confirmados ligados a este número. */
  listAppointments?(barbershopId: string, phone: string, timezone: string): Promise<ManagedAppointment[]>;
  cancel?(barbershopId: string, appointmentId: string): Promise<void>;
  reschedule?(barbershopId: string, appointmentId: string, date: string, time: string): Promise<void>;
  create(input: {
    barbershopId: string;
    serviceId: string;
    customerName: string;
    whatsapp: string;
    responsibleName: string | null;
    responsibleWhatsapp: string | null;
    date: string;
    time: string;
    staffId?: string;
    referenceImageIds?: string[];
    referenceImageUploadSessionId?: string;
    addonIds?: string[];
  }): Promise<void>;
};

export type BookingReply = { reply: string; booking: AiBooking | null; needsHuman?: boolean };

/**
 * Interpreta confirmação/negação/desistência do cliente no fluxo guiado.
 * Aceita variações comuns ("sim, pode confirmar", "confirmado", "👍",
 * "não quero", "melhor não", "quero sair") em vez de exigir a frase exata.
 */
export function parseBookingAffirmation(
  text: string
): "yes" | "no" | "abort" | "human" | null {
  const raw = (text ?? "").trim();
  if (/👍|👌|✅/.test(raw)) return "yes";
  if (/👎/.test(raw)) return "no";

  const value = normalizeAiText(text);
  const tokens = value.split(" ").filter(Boolean);

  if (tokens.includes("atendente") || tokens.includes("humano")) return "human";

  const ABORT = new Set(["sair", "desistir", "parar", "cancelar", "cancela", "esquece"]);
  if (
    ABORT.has(value) ||
    value === "quero sair" ||
    value === "quero desistir" ||
    value === "melhor nao" ||
    value === "nao quero"
  ) {
    return "abort";
  }

  const NO = new Set(["nao", "n", "no", "nunca", "desisto"]);
  if (NO.has(value) || value === "nao quero mais") return "no";

  if (
    ["sim", "s", "confirmo", "confirmado", "ok", "okay", "claro", "pode", "isso mesmo"].includes(
      value
    ) ||
    value.startsWith("sim ") ||
    value.includes("pode confirmar") ||
    value.includes("pode marcar") ||
    value.includes("isso mesmo")
  ) {
    return "yes";
  }
  return null;
}

/** A mesma sessão curta que o link "Remarcar ou cancelar" abre no site. */
async function managementSession(barbershopId: string, appointmentId: string): Promise<string> {
  const appointment = await prisma.appointment.findFirst({
    where: { id: appointmentId, barbershopId },
    select: { publicAccessVersion: true },
  });
  if (!appointment) throw new AppError("Agendamento não encontrado", 404);
  return createPublicAppointmentToken(appointmentId, barbershopId, appointment.publicAccessVersion, "session");
}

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
  async listServices(barbershopId) {
    const services = await prisma.service.findMany({
      where: { barbershopId, active: true, publicBookable: true },
      select: {
        id: true,
        name: true,
        price: true,
        avgTimeMinutes: true,
        category: { select: { name: true } },
        area: true,
      },
      orderBy: { name: "asc" },
      take: 100,
    });
    // Salão com mais de uma modalidade: o robô separa o menu por elas.
    const mixed = new Set(services.map((s) => s.area).filter(Boolean)).size > 1;
    return services.map((service) => ({
      id: service.id,
      name: service.name,
      price: service.price,
      durationMinutes: service.avgTimeMinutes,
      categoryName:
        mixed && service.area ? SERVICE_AREA_LABELS[service.area] : (service.category?.name ?? null),
    }));
  },
  async acceptsPhoto(barbershopId) {
    try {
      await import("@/shared/container");
      const { container } = await import("tsyringe");
      const { ReferenceImagesAvailabilityService } = await import(
        "@/modules/appointments/referenceImages/services/ReferenceImagesAvailabilityService"
      );
      await requestContext.run({ barbershopId }, () =>
        container.resolve(ReferenceImagesAvailabilityService).assertEnabled(barbershopId)
      );
      return true;
    } catch {
      return false;
    }
  },
  async uploadPhoto(barbershopId, phone, image) {
    await import("@/shared/container");
    const { container } = await import("tsyringe");
    const { downloadEvolutionMedia } = await import("@/shared/services/evolutionApiService");
    const { UploadReferenceImageUseCase } = await import(
      "@/modules/appointments/referenceImages/useCases/UploadReferenceImageUseCase"
    );
    const media = await downloadEvolutionMedia(
      image.instanceName,
      image.messageId,
      image.remoteJid,
      new Set(["image/jpeg", "image/png", "image/webp"])
    );
    if (!media) throw new Error("Foto não baixada");
    const uploaded = await requestContext.run({ barbershopId }, () =>
      container.resolve(UploadReferenceImageUseCase).execute({
        barbershopId,
        buffer: media.buffer,
        mimeType: media.mimetype,
        uploadedBy: "PUBLIC",
        phone,
      })
    );
    return { imageId: uploaded.id, uploadSessionId: uploaded.uploadSessionId };
  },
  async listStaff(barbershopId, serviceIds = []) {
    const staff = await listPublicStaffRepository.listUser(barbershopId);
    const areas = serviceIds.length
      ? (
          await prisma.service.findMany({
            where: { id: { in: serviceIds }, barbershopId },
            select: { area: true },
          })
        ).map((service) => service.area)
      : [];
    return staff
      .filter((member) => attendsAreas(member.serviceAreas, areas))
      .map(({ id, name }) => ({ id, name }));
  },
  async listAppointments(barbershopId, phone, timezone) {
    const variants = aiPhoneCandidates(phone);
    const key = salonClientWhatsappKey(phone);
    if (!variants.length || !key) return [];
    const rows = await prisma.appointment.findMany({
      where: {
        barbershopId,
        status: "CONFIRMED",
        date: { gte: new Date(`${getShopToday(timezone)}T00:00:00.000Z`) },
        // O próprio número, ou dependente marcado por este responsável.
        OR: [
          { whatsapp: { in: variants } },
          { responsibleName: { not: null }, client: { normalizedWhatsapp: key } },
        ],
      },
      select: {
        id: true,
        date: true,
        time: true,
        serviceId: true,
        staffId: true,
        customerName: true,
        service: { select: { name: true } },
        staff: { select: { name: true } },
      },
      orderBy: [{ date: "asc" }, { time: "asc" }],
      take: 10,
    });
    return rows.map((row) => ({
      id: row.id,
      date: row.date.toISOString().slice(0, 10),
      time: row.time,
      serviceId: row.serviceId,
      serviceName: row.service?.name ?? "Atendimento",
      staffId: row.staffId,
      staffName: row.staff?.name ?? null,
      customerName: row.customerName,
    }));
  },
  changePolicy: getClientChangePolicy,
  async cancel(barbershopId, appointmentId) {
    await requestContext.run({ barbershopId }, async () => {
      const session = await managementSession(barbershopId, appointmentId);
      await new PublicAppointmentManagementUseCase().cancel(session, "Cancelado pelo WhatsApp");
    });
  },
  async reschedule(barbershopId, appointmentId, date, time) {
    await requestContext.run({ barbershopId }, async () => {
      const session = await managementSession(barbershopId, appointmentId);
      await new PublicAppointmentManagementUseCase().reschedule(session, date, time);
    });
  },
  async listAddons(barbershopId, serviceIds) {
    const all = await requestContext.run({ barbershopId }, () =>
      appointmentQueriesRepository.listServiceAddons(barbershopId)
    );
    return all.filter((addon) => serviceIds.includes(addon.serviceId));
  },
  async listSlots(barbershopId, serviceId, date, staffId, excludeAppointmentId, addonIds) {
    const slots = await requestContext.run({ barbershopId }, () =>
      new GetAvailableSlotsUseCase().execute(barbershopId, serviceId, date, staffId, {
        excludeAppointmentId,
        addonIds,
      })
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

export const brDate = (date: string) => date.split("-").reverse().join("/");

/** Índice da lista: aceita "2", "2.", "item 2", "opcao 2". */
export function parseListIndex(text: string): number | null {
  const match = (text ?? "")
    .trim()
    .match(/^(?:(?:item|opcao|número|numero)\s*)?(\d{1,2})\.?$/i);
  if (!match) return null;
  const index = Number(match[1]);
  return index >= 1 ? index : null;
}

function pickByNumber<T>(text: string, items: T[]): T | undefined {
  const index = parseListIndex(text);
  return index !== null ? items[index - 1] : undefined;
}

const DATE_QUESTION = "Para qual dia? Envie *hoje*, *amanhã* ou a data (ex.: 20/12).";
const PHOTO_QUESTION =
  "Se quiser, envie uma *foto* de referência de como você quer. É opcional: para seguir sem foto, envie *pular*.";

const addonSum = (item: BookingService, key: "unitPrice" | "durationMinutes") =>
  (item.addons ?? []).reduce((sum, addon) => sum + addon[key], 0);
const cartTotal = (cart: BookingService[]) =>
  cart.reduce((sum, item) => sum + (item.price ?? 0) + addonSum(item, "unitPrice"), 0);

function addonsQuestion(booking: AiBooking): string {
  const several = (booking.cart?.length ?? 0) > 1;
  const lines = (booking.addonOptions ?? []).map((addon) => {
    const service = several ? ` (${booking.cart!.find((item) => item.id === addon.serviceId)?.name})` : "";
    const minutes = addon.durationMinutes ? `, +${addon.durationMinutes} min` : "";
    return `${addon.name}${service} — + ${formatPrice(addon.unitPrice)}${minutes}`;
  });
  return `Quer incluir algum adicional?\n\n${numbered(lines)}\n\nResponda com os números (ex.: 1 e 2) ou *pular*.`;
}

/** Antes do dia: oferece os adicionais, porque eles mudam o tempo necessário. */
async function askAddons(result: BookingReply, gateway: BookingGateway): Promise<BookingReply> {
  const booking = result.booking;
  if (booking?.step !== "date" || !gateway.listAddons) return result;
  let options: BookingAddon[] = [];
  try {
    options = await gateway.listAddons(booking.barbershopId, (booking.cart ?? []).map((item) => item.id));
  } catch (err) {
    logger.warn({ err, barbershopId: booking.barbershopId }, "Adicionais indisponíveis no WhatsApp");
  }
  if (!options.length) return result;
  const next: AiBooking = { ...booking, addonOptions: options, step: "addons" };
  const intro = result.reply.split(DATE_QUESTION)[0].trim();
  const more =
    (booking.cart?.length ?? 0) < MAX_SERVICES_PER_BOOKING ? "\nPara incluir outro serviço, envie *mais*." : "";
  return { reply: `${intro}\n\n${addonsQuestion(next)}${more}`.trim(), booking: next };
}

function pickAddons(booking: AiBooking, text: string): BookingReply {
  const options = booking.addonOptions ?? [];
  const value = normalizeAiText(text);
  const skip = /^(pular|nao|n|nenhum|sem|nao quero|sem adicional)$/.test(value);
  const numbers = (text.match(/\d+/g) ?? []).map(Number);
  const valid = numbers.length > 0 && numbers.every((n) => n >= 1 && n <= options.length);
  if (!skip && !valid) {
    return { reply: `Não entendi. ${addonsQuestion(booking)}`, booking };
  }
  const chosen = skip ? [] : options.filter((_, i) => numbers.includes(i + 1));
  const cart = booking.cart!.map((item) => ({
    ...item,
    addons: chosen.filter((addon) => addon.serviceId === item.id),
  }));
  const summary = chosen.length ? `Incluí: ${chosen.map((addon) => addon.name).join(", ")} 👍\n\n` : "";
  return { reply: `${summary}${DATE_QUESTION}`, booking: { ...booking, cart, step: "date" } };
}

function categoryReply(booking: AiBooking, category: string): BookingReply {
  const options = servicesOfCategory(booking.services ?? [], category);
  return {
    reply: `${category}: responda com o número ou o nome.\n\n${serviceLines(options)}\n\nEnvie *voltar* para ver os tipos.`,
    booking: { ...booking, step: "service", category },
  };
}

function menuReply(booking: AiBooking): BookingReply {
  const services = booking.services ?? [];
  const categories = serviceCategories(services);
  const next = { ...booking, step: "service" as const, category: undefined };
  return {
    reply: categories.length
      ? `Qual tipo de serviço?\n\n${numbered(categories)}\n\nResponda com o número ou o nome.`
      : `Qual serviço?\n\n${serviceLines(services)}\n\nResponda com o número ou o nome.`,
    booking: next,
  };
}

async function askService(booking: AiBooking, gateway: BookingGateway): Promise<BookingReply> {
  const services = await gateway.listServices(booking.barbershopId);
  if (!services.length) {
    return { reply: "Ainda não há serviços para agendar por aqui. Um atendente vai te ajudar.", booking: null, needsHuman: true };
  }
  return menuReply({ ...booking, services });
}

function pickService(booking: AiBooking, text: string): BookingReply {
  const services = booking.services ?? [];
  const categories = serviceCategories(services);
  if (booking.category && normalizeAiText(text) === "voltar") return menuReply(booking);

  const choosingCategory = categories.length > 0 && !booking.category;
  if (choosingCategory) {
    const category = resolveListChoice(text, categories, (name) => name);
    if (category.status === "ok") return categoryReply(booking, category.item);
  }
  const options = booking.category ? servicesOfCategory(services, booking.category) : services;
  // Quem já sabe o que quer pode digitar o serviço sem escolher o tipo.
  const byNumberOfCategory = choosingCategory && parseListIndex(text) !== null;
  const choice = byNumberOfCategory
    ? ({ status: "none" } as const)
    : resolveListChoice(text, options, (item) => item.name);

  if (choice.status !== "ok") {
    const labels = choosingCategory && choice.status === "none" ? categories : options.map((item) => item.name);
    const indexes = choice.status === "ambiguous" ? choice.indexes : labels.map((_, i) => i + 1);
    const list = indexes.map((index) => `${index}. ${labels[index - 1]}`).join("\n");
    const intro = choice.status === "ambiguous" ? "Qual delas?" : "Não encontrei esse serviço 🤔";
    return { reply: `${intro} Responda com o número ou o nome:\n\n${list}`, booking };
  }

  const cart = booking.cart ?? [];
  const next = cart.some((item) => item.id === choice.item.id) ? cart : [...cart, choice.item];
  const summary = next
    .map((item) => `• ${item.name}${item.price ? ` — ${formatPrice(item.price)}` : ""}`)
    .join("\n");
  const total = cartTotal(next) ? `\nTotal: ${formatPrice(cartTotal(next))}` : "";
  const more = next.length < MAX_SERVICES_PER_BOOKING ? "\n\nPara incluir outro serviço, envie *mais*." : "";
  return {
    reply: `${summary}${total}\n\n${DATE_QUESTION}${more}`,
    booking: { ...booking, cart: next, category: undefined, step: "date" },
  };
}

const staffQuestion = (options: BookingStaff[]) =>
  `Com quem você quer ser atendido?\n\n${numbered([...options.map((member) => member.name), "Sem preferência"])}\n\nResponda com o número ou o nome.`;

/** Depois do serviço: pergunta o profissional quando há mais de um. */
async function askStaff(result: BookingReply, gateway: BookingGateway): Promise<BookingReply> {
  const booking = result.booking;
  if (booking?.step !== "date" || !gateway.listStaff) return result;
  // Serviço incluído depois: vale o profissional já escolhido.
  if (booking.staffOptions) {
    return result;
  }
  const options = await gateway.listStaff(
    booking.barbershopId,
    (booking.cart ?? []).map((service) => service.id)
  );
  if (options.length < 2) return result;
  const summary = result.reply.split(`\n\n${DATE_QUESTION}`)[0];
  const more = (booking.cart?.length ?? 0) < MAX_SERVICES_PER_BOOKING ? "\nPara incluir outro serviço, envie *mais*." : "";
  return {
    reply: `${summary}\n\n${staffQuestion(options)}${more}`,
    booking: { ...booking, staffOptions: options, step: "staff" },
  };
}

function pickStaff(booking: AiBooking, text: string): BookingReply {
  const options = booking.staffOptions ?? [];
  const value = normalizeAiText(text);
  const any =
    parseListIndex(text) === options.length + 1 ||
    /\b(sem preferencia|qualquer|tanto faz|pular)\b/.test(value);
  if (any) return { reply: DATE_QUESTION, booking: { ...booking, staff: undefined, step: "date" } };

  const choice = resolveListChoice(text.replace(/^\s*com\s+(o\s+|a\s+)?/i, ""), options, (member) => member.name);
  if (choice.status !== "ok") {
    return { reply: `Não entendi. ${staffQuestion(options)}`, booking };
  }
  return {
    reply: `Com ${choice.item.name} 👍\n\n${DATE_QUESTION}`,
    booking: { ...booking, staff: choice.item, step: "date" },
  };
}

const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Inícios em que todos os serviços cabem em sequência (até 30 min de espera entre eles). */
async function findPlans(booking: AiBooking, date: string, gateway: BookingGateway) {
  const cart = booking.cart!;
  const slots = await Promise.all(
    cart.map((item) => {
      const ids = (item.addons ?? []).map((addon) => addon.addonId);
      if (ids.length) {
        return gateway.listSlots(booking.barbershopId, item.id, date, booking.staff?.id, undefined, ids);
      }
      return booking.staff
        ? gateway.listSlots(booking.barbershopId, item.id, date, booking.staff.id)
        : gateway.listSlots(booking.barbershopId, item.id, date);
    })
  );
  const plans: Record<string, string[]> = {};
  for (const start of slots[0]) {
    const times = [start];
    for (let i = 1; i < cart.length; i++) {
      const end = toMinutes(times[i - 1]) + (cart[i - 1].durationMinutes ?? 30) + addonSum(cart[i - 1], "durationMinutes");
      const time = slots[i].find((slot) => toMinutes(slot) >= end && toMinutes(slot) < end + 30);
      if (!time) break;
      times.push(time);
    }
    if (times.length === cart.length) plans[start] = times;
  }
  return plans;
}

async function askTime(booking: AiBooking, date: string, gateway: BookingGateway): Promise<BookingReply> {
  let plans: Record<string, string[]>;
  try {
    plans = await findPlans(booking, date, gateway);
  } catch (err) {
    logger.warn({ err, barbershopId: booking.barbershopId }, "Horários indisponíveis no WhatsApp");
    return { reply: "Não consegui ver os horários agora. Um atendente vai te ajudar.", booking: null, needsHuman: true };
  }
  const slots = Object.keys(plans);
  if (!slots.length) {
    return { reply: `Não há horário livre em ${brDate(date)}. Qual outro dia?`, booking: { ...booking, step: "date" } };
  }
  const listed = slots.slice(0, MAX_SLOTS_LISTED).map((time, i) => `${i + 1}. ${time}`).join("\n");
  const more = slots.length > MAX_SLOTS_LISTED ? `\n\nHá outros até ${slots[slots.length - 1]}; pode digitar, como 16:30.` : "";
  return {
    reply: `Horários livres em ${brDate(date)}:\n\n${listed}${more}\n\nResponda com o número ou o horário.`,
    booking: { ...booking, step: "time", date, slots, plans },
  };
}

function askConfirmation(booking: AiBooking): BookingReply {
  const who =
    booking.forWho === "self"
      ? booking.name
      : `${booking.name} (dependente de ${booking.responsibleName})`;
  const cart = booking.cart!;
  const times = booking.plans![booking.time!];
  const lines = cart
    .map((item, i) => {
      const extras = (item.addons ?? [])
        .map((addon) => `\n   + ${addon.name} — ${formatPrice(addon.unitPrice)}`)
        .join("");
      return `✂️ ${cart.length > 1 ? `${times[i]} ` : ""}${item.name}${item.price ? ` — ${formatPrice(item.price)}` : ""}${extras}`;
    })
    .join("\n");
  const total = cartTotal(cart) ? `\n💰 Total: ${formatPrice(cartTotal(cart))}` : "";
  const staff = booking.staff ? `\n💈 Com ${booking.staff.name}` : "";
  const photo = booking.photo ? "\n📷 Foto de referência recebida" : "";
  return {
    reply: `Confira:\n\n👤 ${who}\n${lines}${staff}\n📅 ${brDate(booking.date!)} às ${booking.time}${total}${photo}\n\nConfirma? *sim* ou *não*.`,
    booking: { ...booking, step: "confirm" },
  };
}

export async function advanceBooking(
  booking: AiBooking,
  text: string,
  phone: string,
  gateway: BookingGateway = prismaBookingGateway,
  now: Date = new Date(),
  image?: BookingImage
): Promise<BookingReply> {
  if (booking.step.startsWith("manage")) {
    return advanceManage(booking, text, phone, gateway, now);
  }
  const value = normalizeAiText(text);
  const affirmation = parseBookingAffirmation(text);
  if (affirmation === "human") {
    return {
      reply: `Vou te passar para um atendente do ${booking.salonName}. Já já alguém te responde por aqui.`,
      booking: null,
      needsHuman: true,
    };
  }
  if (affirmation === "abort" && !(booking.step === "addons" && value === "nao quero")) {
    return {
      reply: `Tudo bem, não marquei nada. Um atendente do ${booking.salonName} pode te ajudar por aqui.${
        /^cancela/.test(value) ? "\n\nPara cancelar um horário já marcado, envie *cancelar* de novo." : ""
      }`,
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
      // Comando ("cancelar", "sim") não é nome de pessoa.
      if (parseBookingAffirmation(text)) return repeat("Não entendi. Qual é o seu nome?");
      const responsibleName = cleanName(text);
      if (!responsibleName) return repeat("Não entendi. Qual é o seu nome?");
      return {
        reply: booking.forWho === "child" ? "Qual é o nome da criança?" : "Qual é o nome da pessoa?",
        booking: { ...booking, responsibleName, step: "name" },
      };
    }
    case "name": {
      if (parseBookingAffirmation(text)) return repeat("Não entendi o nome. Pode escrever de novo?");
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
    case "service":
      return askAddons(await askStaff(pickService(booking, text), gateway), gateway);
    case "staff":
      if (value === "mais" && (booking.cart?.length ?? 0) < MAX_SERVICES_PER_BOOKING) {
        // Pergunta o profissional de novo depois do serviço novo.
        return menuReply({ ...booking, staffOptions: undefined });
      }
      return askAddons(pickStaff(booking, text), gateway);
    case "addons":
      if (value === "mais" && (booking.cart?.length ?? 0) < MAX_SERVICES_PER_BOOKING) {
        return menuReply({ ...booking, staffOptions: undefined });
      }
      return pickAddons(booking, text);
    case "date": {
      if (value === "mais" && (booking.cart?.length ?? 0) < MAX_SERVICES_PER_BOOKING) {
        return menuReply({ ...booking, staffOptions: undefined });
      }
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
      const chosen = { ...booking, time };
      if (!booking.photo && (await gateway.acceptsPhoto?.(booking.barbershopId))) {
        return { reply: PHOTO_QUESTION, booking: { ...chosen, step: "photo" } };
      }
      return askConfirmation(chosen);
    }
    case "photo": {
      if (value === "pular" || affirmation === "no") return askConfirmation(booking);
      const contact = booking.phone ?? salonClientWhatsappKey(phone);
      if (!image || !contact || !gateway.uploadPhoto) return repeat(PHOTO_QUESTION);
      try {
        const uploaded = await gateway.uploadPhoto(booking.barbershopId, contact, image);
        return askConfirmation({ ...booking, photo: uploaded });
      } catch (err) {
        logger.warn({ err, barbershopId: booking.barbershopId }, "Foto de referência não salva");
        return repeat("Não consegui salvar a foto. Envie de novo ou *pular* para seguir sem ela.");
      }
    }
    case "confirm": {
      if (affirmation === "no") {
        return { reply: "Sem problema, não marquei nada. É só chamar quando quiser.", booking: null };
      }
      if (affirmation !== "yes") return repeat("Responda *sim* para confirmar ou *não* para desistir.");
      const contact = salonClientWhatsappKey(phone);
      if (!contact) return { reply: "Não consegui usar este número. Um atendente vai te ajudar.", booking: null, needsHuman: true };
      const dependent = booking.forWho !== "self";
      const cart = booking.cart!;
      const times = booking.plans![booking.time!];
      for (const [i, service] of cart.entries()) {
        try {
          await gateway.create({
            barbershopId: booking.barbershopId,
            serviceId: service.id,
            customerName: booking.name!,
            whatsapp: booking.phone ?? contact,
            responsibleName: dependent ? booking.responsibleName! : null,
            responsibleWhatsapp: dependent ? contact : null,
            date: booking.date!,
            time: times[i],
            ...(booking.staff ? { staffId: booking.staff.id } : {}),
            ...(service.addons?.length ? { addonIds: service.addons.map((addon) => addon.addonId) } : {}),
            ...(i === 0 && booking.photo
              ? {
                  referenceImageIds: [booking.photo.imageId],
                  referenceImageUploadSessionId: booking.photo.uploadSessionId,
                }
              : {}),
          });
        } catch (err) {
          logger.warn({ err, barbershopId: booking.barbershopId }, "Agendamento pelo WhatsApp não concluído");
          if (i === 0) {
            const retry = await askTime(booking, booking.date!, gateway);
            return { ...retry, reply: `Não consegui reservar ${booking.time}.\n\n${retry.reply}` };
          }
          const done = cart.slice(0, i).map((item, n) => `${times[n]} ${item.name}`).join(", ");
          const missing = cart.slice(i).map((item) => item.name).join(", ");
          return {
            reply: `Reservei só: ${done} (${brDate(booking.date!)}). Não consegui reservar: ${missing}. Um atendente vai te ajudar.`,
            booking: null,
            needsHuman: true,
          };
        }
      }
      const changes = (await gateway.changePolicy?.(booking.barbershopId)) ?? {
        cancel: true,
        reschedule: true,
      };
      const words = [changes.reschedule && "*remarcar*", changes.cancel && "*cancelar*"]
        .filter(Boolean)
        .join(" ou ");
      return {
        reply: `Agendado! ✅\n\n${booking.name}, ${brDate(booking.date!)} às ${booking.time}${booking.staff ? ` com ${booking.staff.name}` : ""} no ${booking.salonName}.${words ? `\n\nPara mudar depois, envie ${words}.` : ""}`,
        booking: null,
      };
    }
    default:
      return repeat("Envie *agendar*, *meus horários* ou *atendente*.");
  }
}