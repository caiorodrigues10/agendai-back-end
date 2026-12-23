/**
 * Ver, remarcar e cancelar pelo WhatsApp.
 *
 * Usa o mesmo caso de uso do link "Remarcar ou cancelar" do site: prazo de
 * aviso, política do salão e avisos ao dono valem igual. Nada muda na agenda
 * sem o cliente responder *sim*.
 */
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { normalizeAiText, detectAiIntent } from "./whatsappAiIntent";
import {
  brDate,
  parseBookingAffirmation,
  parseBookingDate,
  parseListIndex,
  type AiBooking,
  type BookingGateway,
  type BookingReply,
} from "./whatsappAiBooking";

const logger = getModuleLogger("whatsapp-ai:manage");

const MAX_SLOTS_LISTED = 12;

export type ManageAction = "list" | "cancel" | "reschedule";

export type ManagedAppointment = {
  id: string;
  date: string;
  time: string;
  serviceId: string;
  serviceName: string;
  staffId: string | null;
  staffName: string | null;
  customerName: string;
};

const LIST_PATTERN =
  /\b(meus? agendamentos?|meus? horarios?|meus? horarios? marcados?|quando e o meu horario|que horas e o meu horario)\b/;

/** A mensagem é um pedido sobre um horário já marcado? */
export function detectManageAction(text: string): ManageAction | null {
  const request = detectClientRequest(text);
  if (request) return request;
  const value = normalizeAiText(text);
  if (/\b(marcar|agendar|reservar)\b/.test(value)) return null;
  return LIST_PATTERN.test(value) ? "list" : null;
}

// Texto já sem acento e em minúsculas.
const THING = "(horario|hora|dia|data|agendamento|marcacao|corte)";
const RESCHEDULE = new RegExp(
  [
    "\\b(remarc|remarqu|remaq|reagend|reajend)\\w*",
    `\\b(mudar?|mudo|trocar?|troco|alterar?|altero|adiar?|adio|antecipar?|antecipo|transferir|passar)\\b.{0,25}\\b${THING}\\b`,
    "\\b(marcar?|agendar?)\\b.{0,15}\\b(outro|outra) (horario|hora|dia|data)\\b",
    "\\b(adiar|adia|antecipar|antecipa)\\b",
  ].join("|")
);
const CANCEL = /\b(cancel|cansel|canel|desmarc|dismarc)\w*/;
/** "não quero cancelar" não é um pedido. */
const NEGATED = /\b(nao|nem) (quero |vou |precisa |preciso )?(cancel|cansel|desmarc|remarc|reagend|mudar|trocar|alterar|adiar)/;

export function detectClientRequest(text: string): "cancel" | "reschedule" | null {
  const value = normalizeAiText(text);
  if (NEGATED.test(value)) return null;
  if (RESCHEDULE.test(value)) return "reschedule";
  if (CANCEL.test(value)) return "cancel";
  const { intent } = detectAiIntent(text);
  return intent === "cancel" || intent === "reschedule" ? intent : null;
}

const firstName = (name: string | null) => name?.trim().split(/\s+/)[0] ?? "";

function describe(item: ManagedAppointment): string {
  const staff = item.staffName ? ` com ${firstName(item.staffName)}` : "";
  return `${brDate(item.date)} às ${item.time} — ${item.serviceName}${staff} (${firstName(item.customerName)})`;
}

const listOf = (items: ManagedAppointment[]) =>
  items.map((item, i) => `${i + 1}. ${describe(item)}`).join("\n");

const LEAVE_HINT = "Para sair sem mudar nada, envie *sair*.";

function askDate(booking: AiBooking, target: ManagedAppointment): BookingReply {
  return {
    reply: `Remarcando:\n${describe(target)}\n\nPara qual dia? Envie *hoje*, *amanhã* ou a data (ex.: 20/12). ${LEAVE_HINT}`,
    booking: { ...booking, target, step: "manageDate" },
  };
}

export function choose(booking: AiBooking, target: ManagedAppointment): BookingReply {
  if (booking.manageAction === "reschedule") return askDate(booking, target);
  return {
    reply: `Cancelar este horário?\n\n${describe(target)}\n\nResponda *sim* para cancelar ou *não* para manter.`,
    booking: { ...booking, target, step: "manageConfirm" },
  };
}

/** null = o canal não sabe mexer na agenda agora; segue o atendimento comum. */
export async function startManage(
  salon: { id: string; name: string; timezone: string },
  action: ManageAction,
  phone: string,
  gateway: BookingGateway
): Promise<BookingReply | null> {
  if (!gateway.listAppointments) return null;
  let appointments: ManagedAppointment[];
  try {
    appointments = await gateway.listAppointments(salon.id, phone, salon.timezone);
  } catch (err) {
    logger.warn({ err, barbershopId: salon.id }, "Agendamentos indisponíveis no WhatsApp");
    return null;
  }
  if (!appointments.length) {
    return {
      reply:
        "Não encontrei horário marcado para este número. Para marcar, envie *agendar*. Se precisar de ajuda, envie *atendente*.",
      booking: null,
    };
  }
  if (action === "list") {
    return {
      reply: `Seus horários:\n\n${listOf(appointments)}\n\nPara mudar, envie *remarcar* ou *cancelar*. Para marcar outro, envie *agendar*.`,
      booking: null,
    };
  }
  const booking: AiBooking = {
    barbershopId: salon.id,
    salonName: salon.name,
    timezone: salon.timezone,
    step: "manageList",
    manageAction: action,
    appointments,
  };
  if (appointments.length === 1) return choose(booking, appointments[0]);
  const verb = action === "cancel" ? "cancelar" : "remarcar";
  return {
    reply: `Qual horário você quer ${verb}?\n\n${listOf(appointments)}\n\nResponda com o número. ${LEAVE_HINT}`,
    booking,
  };
}

async function askNewTime(
  booking: AiBooking,
  date: string,
  gateway: BookingGateway
): Promise<BookingReply> {
  const target = booking.target!;
  let slots: string[];
  try {
    slots = await gateway.listSlots(
      booking.barbershopId,
      target.serviceId,
      date,
      target.staffId ?? undefined,
      target.id
    );
  } catch (err) {
    logger.warn({ err, barbershopId: booking.barbershopId }, "Horários indisponíveis no WhatsApp");
    return {
      reply: "Não consegui ver os horários agora. Um atendente vai te ajudar.",
      booking: null,
      needsHuman: true,
    };
  }
  if (date === target.date) slots = slots.filter((slot) => slot !== target.time);
  if (!slots.length) {
    return {
      reply: `Não há horário livre em ${brDate(date)}. Qual outro dia?`,
      booking: { ...booking, step: "manageDate" },
    };
  }
  const listed = slots
    .slice(0, MAX_SLOTS_LISTED)
    .map((time, i) => `${i + 1}. ${time}`)
    .join("\n");
  const more =
    slots.length > MAX_SLOTS_LISTED
      ? `\n\nHá outros até ${slots[slots.length - 1]}; pode digitar, como 16:30.`
      : "";
  return {
    reply: `Horários livres em ${brDate(date)}:\n\n${listed}${more}\n\nResponda com o número ou o horário.`,
    booking: { ...booking, step: "manageTime", date, slots },
  };
}

async function execute(
  booking: AiBooking,
  phone: string,
  gateway: BookingGateway
): Promise<BookingReply> {
  const target = booking.target!;
  try {
    // O vínculo do número com o horário é conferido de novo antes de mudar.
    const current = await gateway.listAppointments!(booking.barbershopId, phone, booking.timezone);
    if (!current.some((item) => item.id === target.id)) {
      return {
        reply:
          "Esse horário não está mais disponível para alteração. Envie *meus horários* para conferir.",
        booking: null,
      };
    }
    if (booking.manageAction === "cancel") {
      await gateway.cancel!(booking.barbershopId, target.id);
      return {
        reply: `Cancelado ✅\n\n${describe(target)}\n\nPara marcar de novo, envie *agendar*.`,
        booking: null,
      };
    }
    await gateway.reschedule!(booking.barbershopId, target.id, booking.date!, booking.time!);
    return {
      reply: `Remarcado ✅\n\n${describe({ ...target, date: booking.date!, time: booking.time! })}`,
      booking: null,
    };
  } catch (err) {
    logger.warn(
      { err, barbershopId: booking.barbershopId },
      "Alteração pelo WhatsApp não concluída"
    );
    // Regra do salão (prazo, política, horário ocupado): explica ao cliente.
    if (err instanceof AppError) {
      return {
        reply: `${err.message}. Se precisar de ajuda, envie *atendente*.`,
        booking: { ...booking, step: "manageBlocked" },
      };
    }
    return {
      reply: "Não consegui fazer a alteração agora. Um atendente vai te ajudar.",
      booking: null,
      needsHuman: true,
    };
  }
}

export async function advanceManage(
  booking: AiBooking,
  text: string,
  phone: string,
  gateway: BookingGateway,
  now: Date
): Promise<BookingReply> {
  const value = normalizeAiText(text);
  const affirmation = parseBookingAffirmation(text);
  const repeat = (reply: string): BookingReply => ({ reply, booking });
  if (affirmation === "human") {
    return {
      reply: `Vou te passar para um atendente do ${booking.salonName}. Já já alguém te responde por aqui.`,
      booking: null,
      needsHuman: true,
    };
  }
  // "cancelar" sozinho não confirma nem desiste de um cancelamento: pede sim/não.
  const bareCancel = value === "cancelar" || value === "cancela";
  if (affirmation === "abort" && !bareCancel) {
    return { reply: "Tudo bem, não mudei nada.", booking: null };
  }

  switch (booking.step) {
    case "manageList": {
      const index = parseListIndex(text);
      const target = index ? booking.appointments?.[index - 1] : undefined;
      return target
        ? choose(booking, target)
        : repeat(`Responda com o número do horário. ${LEAVE_HINT}`);
    }
    case "manageDate": {
      const date = parseBookingDate(text, booking.timezone, now);
      if (!date)
        return repeat(`Data inválida. Envie *hoje*, *amanhã* ou algo como 20/12. ${LEAVE_HINT}`);
      return askNewTime(booking, date, gateway);
    }
    case "manageTime": {
      const typed = text.trim().match(/^(\d{1,2})[:h](\d{2})?$/i);
      const index = parseListIndex(text);
      const time = typed
        ? booking.slots?.find((slot) => slot === `${typed[1].padStart(2, "0")}:${typed[2] ?? "00"}`)
        : index && index <= MAX_SLOTS_LISTED
          ? booking.slots?.[index - 1]
          : undefined;
      if (!time)
        return repeat("Esse horário não está livre. Escolha um número da lista ou outro horário.");
      return {
        reply: `Remarcar para ${brDate(booking.date!)} às ${time}?\n\nHoje está assim:\n${describe(booking.target!)}\n\nResponda *sim* ou *não*.`,
        booking: { ...booking, time, step: "manageConfirm" },
      };
    }
    case "manageConfirm": {
      if (affirmation === "no") return { reply: "Tudo bem, não mudei nada.", booking: null };
      if (affirmation !== "yes")
        return repeat("Responda *sim* para confirmar ou *não* para manter como está.");
      return execute(booking, phone, gateway);
    }
    default:
      return { reply: "Envie *meus horários*, *agendar* ou *atendente*.", booking: null };
  }
}
