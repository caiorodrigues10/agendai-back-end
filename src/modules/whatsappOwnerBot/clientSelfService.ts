/**
 * Número da plataforma: o cliente só recebe notificações, com duas exceções.
 * Com horário marcado, pode *remarcar* e *cancelar* por aqui quantas vezes
 * quiser. Sem horário em aberto, nada é respondido.
 */
import { WhatsAppAiRepository } from "@/modules/whatsappAi/whatsappAiRepository";
import { createWhatsAppAiStore, type WhatsAppAiStore } from "@/modules/whatsappAi/whatsappAiStore";
import { canonicalAiPhone } from "@/modules/whatsappAi/whatsappAiPhone";
import {
  brDate,
  parseBookingAffirmation,
  parseListIndex,
  prismaBookingGateway,
  type AiBooking,
  type BookingGateway,
} from "@/modules/whatsappAi/whatsappAiBooking";
import {
  advanceManage,
  choose,
  detectClientRequest,
  type ManagedAppointment,
} from "@/modules/whatsappAi/whatsappAiManage";
import { buildManageUrl } from "@/modules/appointments/services/manageLinkBlock";
import { getShopTimezone } from "@/modules/financial/ledger/shopTime";
import { requestContext } from "@/shared/infra/http/requestContext";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";

export { detectClientRequest };

const logger = getModuleLogger("owner-bot:client-self-service");

type Item = ManagedAppointment & { barbershopId: string; salonName: string; timezone: string };

export type ClientSelfServiceDeps = {
  salons?: (phone: string) => Promise<{ id: string; name: string }[]>;
  timezone?: (barbershopId: string) => Promise<string>;
  gateway?: BookingGateway;
  link?: (item: Item) => Promise<string>;
  now?: () => Date;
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

  try {
    const pending = await store.getBooking(key);
    const wanted = detectClientRequest(text);
    if (!pending && !wanted) return null;
    if (!(await store.allowReply(phone))) return null;

    if (pending?.manageAction === "reschedule" && wanted !== "reschedule" && !(wanted === "cancel" && !/^\s*cancela(r)?\s*$/i.test(text))) {
      const items = (pending.appointments ?? []) as Item[];
      let step;
      if (pending.step === "manageList" && parseBookingAffirmation(text) !== "abort") {
        const index = parseListIndex(text);
        const chosen = index ? items[index - 1] : undefined;
        if (!chosen) return "Responda com o número do horário, ou *sair* para não mudar nada.";
        step = choose(
          { ...pending, barbershopId: chosen.barbershopId, salonName: chosen.salonName, timezone: chosen.timezone },
          chosen
        );
      } else {
        step = await requestContext.run({ barbershopId: pending.barbershopId }, () =>
          advanceManage(pending, text, phone, gateway, (deps.now ?? (() => new Date()))())
        );
      }
      // Regra do salão (prazo, horário ocupado) encerra o pedido: é só enviar de novo.
      const blocked = step.booking?.step === "manageBlocked";
      await store.setBooking(key, blocked ? null : step.booking);
      if (step.needsHuman) return "Não consegui fazer isso agora. Fale direto com o estabelecimento, por favor.";
      return blocked
        ? step.reply.replace("Se precisar de ajuda, envie *atendente*.", "Envie *remarcar* para tentar outro horário.")
        : step.reply;
    }

    if (pending && pending.manageAction !== "reschedule" && wanted !== "reschedule") {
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

    const single = items.length === 1 ? items[0] : undefined;
    const request = {
      barbershopId: items[0].barbershopId,
      salonName: items[0].salonName,
      timezone: items[0].timezone,
      step: "manageList",
      manageAction: wanted!,
      appointments: items,
    } as AiBooking;
    const list = items.map((item, i) => `*${i + 1}.*\n${describe(item)}`).join("\n\n");

    if (wanted === "reschedule") {
      if (!single) {
        await store.setBooking(key, request);
        return `Qual horário você quer remarcar?\n\n${list}\n\nResponda com o número, ou *sair*.`;
      }
      const step = choose(request, single);
      await store.setBooking(key, step.booking);
      return `${step.reply}\n\nSe preferir, escolha pelo link:\n${await (deps.link ?? manageLink)(single)}`;
    }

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
    return `Qual horário você quer cancelar?\n\n${list}\n\nResponda com o número, ou *sair*.`;
  } catch (err) {
    logger.warn({ err }, "Pedido do cliente pelo WhatsApp não concluído");
    if (err instanceof AppError) return `${err.message}. Fale direto com o estabelecimento, por favor.`;
    return "Não consegui fazer isso agora. Fale direto com o estabelecimento, por favor.";
  }
}
