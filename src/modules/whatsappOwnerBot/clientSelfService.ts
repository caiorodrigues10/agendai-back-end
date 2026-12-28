/**
 * Número da plataforma: o cliente só recebe notificações, com poucas exceções:
 * *minhas reservas* / *cancelar reserva* (produtos). Além delas, *remarcar* devolve o link do site e *cancelar* cancela por aqui, depois do
 * *sim*. Qualquer outra mensagem fica sem resposta.
 */
import { WhatsAppAiRepository } from "@/modules/whatsappAi/whatsappAiRepository";
import { createWhatsAppAiStore, type WhatsAppAiStore } from "@/modules/whatsappAi/whatsappAiStore";
import { normalizeAiText } from "@/modules/whatsappAi/whatsappAiIntent";
import { canonicalAiPhone } from "@/modules/whatsappAi/whatsappAiPhone";
import {
  brDate,
  parseBookingAffirmation,
  parseListIndex,
  prismaBookingGateway,
  type AiBooking,
  type BookingGateway,
} from "@/modules/whatsappAi/whatsappAiBooking";
import { detectManageAction, type ManagedAppointment } from "@/modules/whatsappAi/whatsappAiManage";
import { buildManageUrl } from "@/modules/appointments/services/manageLinkBlock";
import { getShopTimezone } from "@/modules/financial/ledger/shopTime";
import { requestContext } from "@/shared/infra/http/requestContext";
import { prisma } from "@/libs/prismaClient";
import {
  handleClientReservation,
  type ClientReservationGateway,
} from "@/modules/productReservations/clientReservationChat";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("owner-bot:client-self-service");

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
  const known = detectManageAction(text);
  return known === "cancel" || known === "reschedule" ? known : null;
}

type Item = ManagedAppointment & { barbershopId: string; salonName: string; timezone: string };

export type ClientSelfServiceDeps = {
  salons?: (phone: string) => Promise<{ id: string; name: string }[]>;
  timezone?: (barbershopId: string) => Promise<string>;
  gateway?: BookingGateway;
  link?: (item: Item) => Promise<string>;
  reservations?: ClientReservationGateway;
  store?: Pick<WhatsAppAiStore, "getBooking" | "setBooking" | "allowReply">;
};

let defaultStore: WhatsAppAiStore | undefined;

async function manageLink(item: Item): Promise<string> {
  const row = await requestContext.run({ barbershopId: item.barbershopId }, () =>
    prisma.appointment.findFirst({
      where: { id: item.id, barbershopId: item.barbershopId },
      select: { publicAccessVersion: true },
    })
  );
  return `👉 ${buildManageUrl(item.id, row?.publicAccessVersion)}`;
}

const describe = (item: Item) =>
  `📅 ${brDate(item.date)} às ${item.time}\n✂️ ${item.serviceName}${
    item.staffName ? ` com ${item.staffName.trim().split(/\s+/)[0]}` : ""
  }\n📍 ${item.salonName}`;

const askConfirm = (item: Item) =>
  `Quer mesmo cancelar este horário?\n\n${describe(item)}\n\nResponda *sim* para cancelar ou *não* para manter.`;

/** null = não responder nada. */
export async function replyToClient(
  rawPhone: string,
  text: string,
  deps: ClientSelfServiceDeps = {}
): Promise<string | null> {
  const phone = canonicalAiPhone(rawPhone);
  if (!phone || !text.trim()) return null;
  const store = deps.store ?? (defaultStore ??= createWhatsAppAiStore());
  const gateway = deps.gateway ?? prismaBookingGateway;
  const salons =
    deps.salons ?? ((p: string) => new WhatsAppAiRepository().resolveSalonsByPhone(p));
  const timezone = deps.timezone ?? getShopTimezone;
  const key = `self-service:${phone}`;

  const listFor = (barbershopId: string, zone: string) =>
    requestContext.run({ barbershopId }, () =>
      gateway.listAppointments!(barbershopId, phone, zone)
    );

  // Reservas de produto primeiro: "cancelar reserva" não é cancelar horário.
  const reservationReply = await handleClientReservation({
    phone,
    text,
    key,
    store,
    gateway: deps.reservations,
  });
  if (reservationReply) {
    await store.setBooking(key, null);
    // Um cancelamento já feito é sempre respondido, mesmo no limite de respostas.
    const done = reservationReply.startsWith("Reserva cancelada");
    return (await store.allowReply(phone)) || done ? reservationReply : null;
  }

  try {
    const pending = await store.getBooking(key);
    const wanted = detectClientRequest(text);
    if (!pending && !wanted) return null;
    if (!(await store.allowReply(phone))) return null;

    if (pending && wanted !== "reschedule") {
      const items = (pending.appointments ?? []) as Item[];
      const answer = parseBookingAffirmation(text);
      const bareCancel = /^\s*cancela(r)?\s*$/i.test(text);
      if (answer === "no" || (answer === "abort" && !bareCancel)) {
        await store.setBooking(key, null);
        return "Tudo certo, seu horário continua marcado. Até lá! 😊";
      }
      const target = pending.target as Item | undefined;
      if (!target) {
        const index = parseListIndex(text);
        const chosen = index ? items[index - 1] : undefined;
        if (!chosen) return "Responda com o número do horário, ou *sair* para não mudar nada.";
        await store.setBooking(key, { ...pending, target: chosen, step: "manageConfirm" });
        return askConfirm(chosen);
      }
      if (answer !== "yes") return "Responda *sim* para cancelar ou *não* para manter.";
      await store.setBooking(key, null);
      // O vínculo do número com o horário é conferido de novo antes de cancelar.
      const current = await listFor(target.barbershopId, target.timezone);
      if (!current.some((item) => item.id === target.id)) {
        return "Esse horário já não está mais marcado. 😊";
      }
      await gateway.cancel!(target.barbershopId, target.id);
      return `Prontinho, seu horário foi cancelado ✅\n\n${describe(target)}\n\nA vaga já foi liberada. Obrigado por avisar, esperamos você em breve! 💛`;
    }

    if (pending) await store.setBooking(key, null);
    const items: Item[] = [];
    for (const salon of await salons(phone)) {
      const zone = await timezone(salon.id);
      for (const appointment of await listFor(salon.id, zone)) {
        items.push({ ...appointment, barbershopId: salon.id, salonName: salon.name, timezone: zone });
      }
    }
    // Número sem nenhum horário (ou desconhecido) não recebe resposta.
    if (!items.length) return null;

    // Salão que bloqueou a mudança não recebe o pedido nem manda o link.
    const action = wanted === "reschedule" ? "reschedule" : "cancel";
    const allowed: Item[] = [];
    for (const item of items) {
      const policy = await gateway.changePolicy?.(item.barbershopId);
      if (policy?.[action] !== false) allowed.push(item);
    }
    if (!allowed.length) {
      const names = [...new Set(items.map((item) => item.salonName))].join(", ");
      const what = action === "cancel" ? "O cancelamento" : "A remarcação";
      return `${what} por aqui não está disponível. Fale direto com ${names}, por favor.`;
    }
    items.splice(0, items.length, ...allowed);

    if (wanted === "reschedule") {
      const blocks = await Promise.all(
        items.map(async (item) => `${describe(item)}\n${await (deps.link ?? manageLink)(item)}`)
      );
      return `Claro! É só tocar no link para escolher o novo horário 👇\n\n${blocks.join("\n\n")}`;
    }

    const single = items.length === 1 ? items[0] : undefined;
    await store.setBooking(key, {
      barbershopId: items[0].barbershopId,
      salonName: items[0].salonName,
      timezone: items[0].timezone,
      step: single ? "manageConfirm" : "manageList",
      manageAction: "cancel",
      appointments: items,
      target: single,
    } as AiBooking);
    if (single) return askConfirm(single);
    const list = items.map((item, i) => `*${i + 1}.*\n${describe(item)}`).join("\n\n");
    return `Qual horário você quer cancelar?\n\n${list}\n\nResponda com o número, ou *sair*.`;
  } catch (err) {
    logger.warn({ err }, "Pedido do cliente pelo WhatsApp não concluído");
    if (err instanceof AppError) return `${err.message}. Fale direto com o estabelecimento, por favor.`;
    return "Não consegui fazer isso agora. Fale direto com o estabelecimento, por favor.";
  }
}
