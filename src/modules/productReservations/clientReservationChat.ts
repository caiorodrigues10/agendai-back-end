/**
 * "Minhas reservas" e cancelamento pelo próprio cliente no WhatsApp.
 * O telefone da conversa é a identidade: só aparecem reservas feitas com ele.
 */
import { prisma } from "@/libs/prismaClient";
import { requestContext } from "@/shared/infra/http/requestContext";
import { normalizeAiText } from "@/modules/whatsappAi/whatsappAiIntent";
import { aiPhoneCandidates } from "@/modules/whatsappAi/whatsappAiPhone";
import {
  parseBookingAffirmation,
  parseListIndex,
  type AiBooking,
} from "@/modules/whatsappAi/whatsappAiBooking";
import type { WhatsAppAiStore } from "@/modules/whatsappAi/whatsappAiStore";
import { getModuleLogger } from "@/shared/utils/logger";
import { formatPickupDeadline } from "./reservationClientNotify";

const logger = getModuleLogger("productReservations:client-chat");

export type ClientReservation = {
  id: string;
  barbershopId: string;
  shopName: string;
  timezone: string;
  productName: string;
  quantity: number;
  expiresAt: Date;
};

export type ClientReservationGateway = {
  list(phone: string, barbershopId?: string): Promise<ClientReservation[]>;
  cancel(item: ClientReservation): Promise<void>;
};

export const prismaClientReservationGateway: ClientReservationGateway = {
  async list(phone, barbershopId) {
    const rows = await prisma.productReservation.findMany({
      where: {
        ...(barbershopId ? { barbershopId } : {}),
        whatsapp: { in: aiPhoneCandidates(phone) },
        status: "RESERVED",
        expiresAt: { gt: new Date() },
      },
      select: {
        id: true,
        barbershopId: true,
        quantity: true,
        expiresAt: true,
        product: { select: { name: true } },
        barbershop: { select: { name: true, timezone: true } },
      },
      orderBy: { expiresAt: "asc" },
      take: 10,
    });
    return rows.map((row) => ({
      id: row.id,
      barbershopId: row.barbershopId,
      quantity: row.quantity,
      expiresAt: row.expiresAt,
      productName: row.product.name,
      shopName: row.barbershop.name,
      timezone: row.barbershop.timezone || "America/Sao_Paulo",
    }));
  },
  async cancel(item) {
    // Import tardio: o atendente não carrega o DI de reservas em toda mensagem.
    const { container } = await import("tsyringe");
    const { ProductReservationUseCases } = await import("./productReservationUseCases");
    await requestContext.run({ barbershopId: item.barbershopId }, async () => {
      // O cliente recebe a resposta na conversa; não precisa de segundo aviso.
      await container
        .resolve(ProductReservationUseCases)
        .updateStatus(item.id, item.barbershopId, { status: "CANCELED" }, { notifyClient: false });
    });
  },
};

const LIST = /\b(minhas? reservas?|meus? produtos? reservad[oa]s?)\b/;
const CANCEL = /\b(cancelar|cancela|cancele|cancelamento|desistir|desisto)\b.*\b(reservas?|produto)\b/;
const NEGATED = /\b(nao|nem) (quero |vou |precisa |preciso )?(cancel|desist)/;

export function detectReservationRequest(text: string): "list" | "cancel" | null {
  const value = normalizeAiText(text);
  if (NEGATED.test(value)) return null;
  if (CANCEL.test(value)) return "cancel";
  return LIST.test(value) ? "list" : null;
}

type Store = Pick<WhatsAppAiStore, "getBooking" | "setBooking">;
type Pending = { items: (Omit<ClientReservation, "expiresAt"> & { expiresAt: string })[]; target?: number };

const revive = (item: Pending["items"][number]): ClientReservation => ({
  ...item,
  expiresAt: new Date(item.expiresAt),
});

const describe = (item: ClientReservation) =>
  `${item.quantity}× ${item.productName} — ${item.shopName}\nRetirar até ${formatPickupDeadline(item.expiresAt, item.timezone)}`;

const ask = (item: ClientReservation) =>
  `Cancelar esta reserva?\n\n${describe(item)}\n\nResponda *sim* para cancelar ou *não* para manter.`;

/** null = a mensagem não é sobre reserva; segue o atendimento normal. */
export async function handleClientReservation(input: {
  phone: string;
  text: string;
  key: string;
  store: Store;
  barbershopId?: string;
  gateway?: ClientReservationGateway;
}): Promise<string | null> {
  const { phone, text, store, barbershopId } = input;
  const gateway = input.gateway ?? prismaClientReservationGateway;
  const key = `reservation:${input.key}`;
  const save = (value: Pending | null) => store.setBooking(key, value as unknown as AiBooking | null);
  try {
    const saved = (await store.getBooking(key)) as unknown as Pending | null;
    const pending = Array.isArray(saved?.items) ? saved : null;
    const wanted = detectReservationRequest(text);

    if (pending && !wanted) {
      const answer = parseBookingAffirmation(text);
      const index = parseListIndex(text);
      if (pending.target === undefined) {
        if (index && pending.items[index - 1]) {
          await save({ ...pending, target: index - 1 });
          return ask(revive(pending.items[index - 1]));
        }
        await save(null);
        return answer === "no" || answer === "abort" ? "Tudo certo, nada foi alterado." : null;
      }
      await save(null);
      if (answer === "no" || answer === "abort") return "Tudo certo, sua reserva continua valendo. 😊";
      if (answer !== "yes") return null;
      const target = revive(pending.items[pending.target]);
      const current = await gateway.list(phone, target.barbershopId);
      if (!current.some((item) => item.id === target.id)) return "Essa reserva já não está mais aberta.";
      await gateway.cancel(target);
      return `Reserva cancelada ✅\n\n${target.quantity}× ${target.productName} — ${target.shopName}`;
    }

    if (!wanted) return null;
    const items = await gateway.list(phone, barbershopId);
    if (!items.length) {
      await save(null);
      return wanted === "list"
        ? "Você não tem reserva de produto aberta. Para ver horários marcados, envie *meus horários*."
        : null;
    }
    const stored = items.map((item) => ({ ...item, expiresAt: item.expiresAt.toISOString() }));
    if (wanted === "list") {
      await save(null);
      return `Suas reservas:\n\n${items.map((item, i) => `${i + 1}. ${describe(item)}`).join("\n\n")}\n\nPara desistir, envie *cancelar reserva*.`;
    }
    if (items.length === 1) {
      await save({ items: stored, target: 0 });
      return ask(items[0]);
    }
    await save({ items: stored });
    return `Qual reserva cancelar?\n\n${items.map((item, i) => `${i + 1}. ${describe(item)}`).join("\n\n")}\n\nResponda com o número, ou *sair*.`;
  } catch (err) {
    logger.warn({ err }, "Pedido de reserva do cliente não concluído");
    return "Não consegui fazer isso agora. Fale direto com o estabelecimento, por favor.";
  }
}
