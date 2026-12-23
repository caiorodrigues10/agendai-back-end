/**
 * Entrada na fila pelo WhatsApp: serviço → nome (se ainda não for conhecido) →
 * confirmação de que a pessoa está a caminho. As regras de salão aberto, fila
 * pausada e duplicidade são as mesmas do site (JoinQueueUseCase).
 */
import { randomUUID } from "node:crypto";
import { container } from "tsyringe";
import { prisma } from "@/libs/prismaClient";
import { requestContext } from "@/shared/infra/http/requestContext";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { supportsQueue } from "@/shared/utils/operationMode";
import { detectAiIntent, normalizeAiText } from "./whatsappAiIntent";
import { aiPhoneCandidates } from "./whatsappAiPhone";
import { matchAiService } from "./whatsappAiResponses";
import type { AiSalonContext } from "./whatsappAi.types";

const logger = getModuleLogger("whatsapp-ai:queue-join");

export type QueueJoinState = {
  barbershopId: string;
  step: "service" | "name" | "confirm";
  serviceName?: string;
  customerName?: string;
};

export interface QueueJoinGateway {
  /** null = pode entrar; texto = motivo para não começar. */
  blocked(barbershopId: string, phone: string): Promise<string | null>;
  knownName(barbershopId: string, phone: string): Promise<string | null>;
  join(input: {
    barbershopId: string;
    serviceName: string;
    customerName: string;
    whatsapp: string;
  }): Promise<void>;
}

export const prismaQueueJoinGateway: QueueJoinGateway = {
  async blocked(barbershopId, phone) {
    return requestContext.run({ barbershopId }, async () => {
      const shop = await prisma.barbershop.findUnique({
        where: { id: barbershopId },
        select: { operationMode: true },
      });
      if (!shop || !supportsQueue(shop.operationMode as never)) {
        return "Aqui o atendimento é só com horário marcado, então não temos fila. Para marcar, envie *agendar*. 📅";
      }
      const { getShopOpenState } = await import("@/modules/barbershops/utils/getShopOpenState");
      const state = await getShopOpenState(barbershopId);
      if (!state.open) return "O salão está fechado agora, então a fila não está aberta. 🕐";
      if (state.queueClosed) return "A fila de hoje já foi encerrada. 🙏";
      const own = await prisma.queueItem.findFirst({
        where: {
          barbershopId,
          whatsapp: { in: aiPhoneCandidates(phone) },
          status: { in: ["WAITING", "IN_CHAIR"] },
          archivedAt: null,
        },
        select: { id: true },
      });
      return own ? "Você já está na fila. 🙌 Envie *fila* para ver sua posição." : null;
    });
  },

  async knownName(barbershopId, phone) {
    const keys = aiPhoneCandidates(phone).map((value) => value.replace(/^55(?=\d{10,11}$)/, ""));
    const client = await requestContext.run({ barbershopId }, async () =>
      prisma.salonClient.findFirst({
        where: { barbershopId, normalizedWhatsapp: { in: keys } },
        select: { name: true },
      })
    );
    return client?.name?.trim() || null;
  },

  async join({ serviceName, ...input }) {
    const { JoinQueueUseCase } = await import("@/modules/queue/useCases/joinQueue/JoinQueueUseCase");
    await requestContext.run({ barbershopId: input.barbershopId }, async () => {
      const service = await prisma.service.findFirst({
        where: { barbershopId: input.barbershopId, name: serviceName, active: true, publicBookable: true },
        select: { id: true },
      });
      if (!service) throw new AppError("Esse serviço não está mais disponível", 400);
      await container
        .resolve(JoinQueueUseCase)
        .execute({ ...input, serviceId: service.id, customerId: randomUUID() });
    });
  },
};

export function wantsToJoinQueue(text: string): boolean {
  const value = normalizeAiText(text);
  if (/\b(sair|sai|tirar|tira|nao)\b/.test(value)) return false;
  if (/\b(pegar|quero|tirar) (uma )?senha\b|\b(quero|vou) (esperar|ficar) na fila\b/.test(value)) return true;
  return /\b(entrar|entro|marcar|coloca\w*|colocar|bota\w*|poe|pegar|pego)\b.{0,20}\bfila\b/.test(value);
}

const ABORT = /^(sair|cancelar|cancela|nao|2|deixa|deixa pra la|desisto)$/;
const AGREE = /^(1|sim|s|confirmo|confirmar|pode|isso|ok|estou|to|estou a caminho|to indo)$/;

type Step = { reply: string; state: QueueJoinState | null };

const askName = "Qual é o seu nome?";

const askConfirm = (state: QueueJoinState, salon: AiSalonContext) =>
  `Vou te colocar na fila do ${salon.name}:\n\n👤 ${state.customerName}\n✂️ ${state.serviceName}\n\n` +
  "Entre só se já estiver no local ou a caminho.\n\nResponda *1* para entrar ou *2* para desistir.";

/** null = a mensagem não é deste fluxo; segue o atendimento comum. */
export async function queueJoinStep(
  salon: AiSalonContext,
  state: QueueJoinState | null,
  phone: string,
  text: string,
  gateway: QueueJoinGateway
): Promise<Step | null> {
  const current = state?.barbershopId === salon.id ? state : null;
  const starting = wantsToJoinQueue(text);
  if (!current && !starting) return null;
  const value = normalizeAiText(text);

  try {
    if (starting) {
      const reason = await gateway.blocked(salon.id, phone);
      if (reason) return { reply: reason, state: null };
      if (!salon.services.length) return null;
      const list = salon.services.map((service, i) => `*${i + 1}.* ${service.name}`).join("\n");
      return {
        reply: `Vamos lá! Qual serviço você quer?\n\n${list}\n\nResponda com o número, ou *sair*.`,
        state: { barbershopId: salon.id, step: "service" },
      };
    }

    const step = current!;
    if (/\b(atendente|humano)\b/.test(value)) return null;
    if (ABORT.test(value)) return { reply: "Tudo bem, não te coloquei na fila. 😊", state: null };

    if (step.step === "service") {
      const index = /^\d{1,2}$/.test(value) ? Number(value) : 0;
      const service = index ? salon.services[index - 1] : matchAiService(text, salon.services);
      if (!service) {
        // Outra pergunta no meio do caminho: responde normalmente.
        if (!["unknown", "greeting"].includes(detectAiIntent(text).intent)) return null;
        return { reply: "Responda com o número do serviço, ou *sair*.", state: step };
      }
      const customerName = (await gateway.knownName(salon.id, phone)) ?? undefined;
      const next: QueueJoinState = {
        ...step,
        serviceName: service.name,
        customerName,
        step: customerName ? "confirm" : "name",
      };
      return { reply: customerName ? askConfirm(next, salon) : askName, state: next };
    }

    if (step.step === "name") {
      if (!["unknown", "greeting"].includes(detectAiIntent(text).intent)) return null;
      const customerName = text.trim().slice(0, 80);
      if (!/\p{L}{2}/u.test(customerName)) return { reply: askName, state: step };
      const next: QueueJoinState = { ...step, customerName, step: "confirm" };
      return { reply: askConfirm(next, salon), state: next };
    }

    if (!AGREE.test(value)) {
      if (!["unknown", "greeting"].includes(detectAiIntent(text).intent)) return null;
      return { reply: "Responda *1* para entrar na fila ou *2* para desistir.", state: step };
    }
    await gateway.join({
      barbershopId: salon.id,
      serviceName: step.serviceName!,
      customerName: step.customerName!,
      whatsapp: phone,
    });
    return {
      reply: "Pronto, você está na fila! ✅\n\nEnvie *fila* para ver sua posição. Avisamos quando chegar sua vez.",
      state: null,
    };
  } catch (err) {
    logger.warn({ err }, "Entrada na fila pelo WhatsApp não concluída");
    const reason = err instanceof AppError ? `${err.message}. ` : "Não consegui te colocar na fila. ";
    return { reply: `${reason}Se precisar, responda "atendente".`, state: null };
  }
}
