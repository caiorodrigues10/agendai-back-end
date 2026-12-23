import { notifyAiHandoff } from "./whatsappAiHandoffNotice";
import { clearAiHumanPause, countStreak, isAiPausedByHuman } from "@/shared/services/humanPause";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import {
  detectAiIntent,
  isAiAcknowledgement,
  normalizeAiText,
  shouldEscalate,
  type AiIntent,
} from "./whatsappAiIntent";
import { buildAiResponse, matchAiService } from "./whatsappAiResponses";
import { prismaInfoGateway, type InfoGateway } from "./whatsappAiInfo";
import {
  cancelHandoffReply,
  invoiceReply,
  loyaltyReply,
  matchAiProducts,
  pixReply,
  productsReply,
  promotionsReply,
  queueReply,
  rescheduleHandoffReply,
} from "./whatsappAiInfoReplies";
import { canonicalAiPhone, maskAiPhone } from "./whatsappAiPhone";
import { WhatsAppAiRepository } from "./whatsappAiRepository";
import { createWhatsAppAiStore, type WhatsAppAiStore } from "./whatsappAiStore";
import { EvolutionWhatsAppAiMessenger, type WhatsAppAiMessenger } from "./whatsappAiMessenger";
import { hasWhatsAppAiAccess } from "./whatsappAiSubscription";
import { resolveAiInstanceRoute } from "./whatsappAiWebhook";
import {
  advanceBooking,
  parseBookingAffirmation,
  prismaBookingGateway,
  startBooking,
  supportsGuidedBooking,
  type AiBooking,
  type BookingGateway,
  type BookingImage,
  type BookingReply,
} from "./whatsappAiBooking";
import {
  prismaQueueJoinGateway,
  queueJoinStep,
  type QueueJoinGateway,
  type QueueJoinState,
} from "./whatsappAiQueueJoin";
import { detectManageAction, startManage } from "./whatsappAiManage";
import type {
  AiHandleOutcome,
  AiInboundMessage,
  AiResolvedSalon,
  AiSalonContext,
} from "./whatsappAi.types";

/**
 * Atendente de IA do salão.
 *
 * Regras:
 * - o salão atendido é resolvido pelo número do cliente (portal do cliente ou
 *   CRM do salão); com mais de uma unidade, o cliente escolhe;
 * - a resposta sai pela mesma instância em que o cliente escreveu;
 * - a mensagem é respondida com dados REAIS do salão (endereço, horários,
 *   preços cadastrados);
 * - mensagem não entendida recebe o menu; a conversa só vai para um humano a
 *   pedido do cliente (ou quando o fluxo exige), e o dono é avisado.
 */

const logger = getModuleLogger("whatsapp-ai:service");

export type WhatsAppAiServiceDeps = {
  repo?: WhatsAppAiRepository;
  store?: WhatsAppAiStore;
  messenger?: WhatsAppAiMessenger;
  hasAccess?: (barbershopId: string) => Promise<boolean>;
  now?: () => Date;
  booking?: BookingGateway;
  info?: InfoGateway;
  queueJoin?: QueueJoinGateway;
  isPausedByHuman?: (barbershopId: string, phone: string) => Promise<boolean>;
  clearHumanPause?: (barbershopId: string, phone: string) => Promise<void>;
  notifyHandoff?: (
    barbershopId: string,
    phone: string,
    conversationId: string,
    reason?: "waiting" | "misunderstood"
  ) => Promise<void>;
  countMisses?: (key: string, missed: boolean) => Promise<number>;
};

const AUDIO_REPLY = "Ainda não consigo ouvir áudios. Pode escrever sua mensagem, por favor?";

export type AiProcessedMessage = {
  conversationId: string;
  message: unknown;
  intent: AiIntent;
  confidence: number;
  transferredToHuman: boolean;
  handledBy: "AI" | "HUMAN" | "HYBRID";
  reply: string;
};

/** "1", "2", "2.", "unidade 2", nome da unidade — escolha de salão pelo cliente. */
function parseSelectionIndex(text: string): number | null {
  const normalized = (text ?? "").trim();
  const match = normalized.match(/^(?:(?:unidade|opcao|item)\s*)?(\d{1,2})\.?$/i);
  if (!match) return null;
  const index = Number(match[1]);
  return index >= 1 && index <= 20 ? index : null;
}

function matchSalonByName(text: string, options: AiResolvedSalon[]): AiResolvedSalon | null {
  const value = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
  if (!value) return null;
  return (
    options.find(
      (option) =>
        value ===
        option.name
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
    ) ?? null
  );
}

const RETURN_TO_BOT_PATTERN =
  /^(voltar ao bot|quero (o )?bot|quero a ia|de volta ao bot|pode voltar|bot)\b/;

function isReturnToBotText(text: string): boolean {
  const normalized = text
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return RETURN_TO_BOT_PATTERN.test(normalized) || normalized.includes("voltar ao bot");
}

function buildShopClarification(options: AiResolvedSalon[]): string {
  const list = options.map((option, index) => `${index + 1}. ${option.name}`).join("\n");
  return `Você é cliente de ${options.length} unidades. Qual delas?\n\n${list}\n\nResponda com o número da unidade.`;
}

export class WhatsAppAiService {
  private repo: WhatsAppAiRepository;
  private store: WhatsAppAiStore;
  private messenger: WhatsAppAiMessenger;
  private hasAccess: (barbershopId: string) => Promise<boolean>;
  private now: () => Date;
  private booking: BookingGateway;
  private info: InfoGateway;
  private queueJoin: QueueJoinGateway;
  private isPausedByHuman: (barbershopId: string, phone: string) => Promise<boolean>;

  private clearHumanPause: (barbershopId: string, phone: string) => Promise<void>;
  private notifyHandoff: NonNullable<WhatsAppAiServiceDeps["notifyHandoff"]>;
  private countMisses: NonNullable<WhatsAppAiServiceDeps["countMisses"]>;

  constructor(deps: WhatsAppAiServiceDeps = {}) {
    this.repo = deps.repo ?? new WhatsAppAiRepository();
    this.store = deps.store ?? createWhatsAppAiStore();
    this.messenger = deps.messenger ?? new EvolutionWhatsAppAiMessenger();
    this.hasAccess = deps.hasAccess ?? hasWhatsAppAiAccess;
    this.now = deps.now ?? (() => new Date());
    this.booking = deps.booking ?? prismaBookingGateway;
    this.info = deps.info ?? prismaInfoGateway;
    this.queueJoin = deps.queueJoin ?? prismaQueueJoinGateway;
    this.isPausedByHuman = deps.isPausedByHuman ?? isAiPausedByHuman;
    this.clearHumanPause = deps.clearHumanPause ?? clearAiHumanPause;
    this.notifyHandoff = deps.notifyHandoff ?? notifyAiHandoff;
    this.countMisses =
      deps.countMisses ?? ((key, missed) => countStreak(key, missed, 60 * 60).catch(() => 0));
  }

  // ─── Entrada em tempo real (Evolution) ─────────────────────────────────────

  async handleIncoming(message: AiInboundMessage): Promise<AiHandleOutcome> {
    const phone = canonicalAiPhone(message.phone);
    const text = (message.text ?? "").trim() || (message.image ? "[foto]" : message.audio ? "[áudio]" : "");
    if (!phone || !text) return { status: "ignored", reason: "mensagem vazia" };
    // Número curto demais não identifica cliente (e é o formato de grupo).
    if (phone.length < 10) return { status: "ignored", reason: "número inválido" };

    // Idempotência: a Evolution reenvia a mesma mensagem (key.id) em retries.
    // A marca só é concluída ao fim do processamento; falha transitória
    // libera a chave e relança para o BullMQ tentar de novo.
    const acquired = this.store.beginMessageProcessing
      ? await this.store.beginMessageProcessing(message.messageId)
      : !(await this.store.markMessageSeen(message.messageId));
    if (!acquired) return { status: "ignored", reason: "mensagem já processada" };

    try {
      const outcome = await this.handleIncomingInner(message, phone, text);
      await this.store.completeMessageProcessing?.(message.messageId);
      return outcome;
    } catch (err) {
      await this.store.releaseMessageProcessing?.(message.messageId).catch(() => undefined);
      throw err;
    }
  }

  private async handleIncomingInner(
    message: AiInboundMessage,
    phone: string,
    text: string
  ): Promise<AiHandleOutcome> {
    const route = message.platformLine
      ? ({ kind: "ai_line" } as const)
      : resolveAiInstanceRoute(message.instanceName);
    if (route.kind === "ignored") {
      return { status: "ignored", reason: route.reason };
    }

    const image = message.image
      ? { messageId: message.messageId, instanceName: message.instanceName, ...message.image }
      : undefined;
    // Foto sem legenda só interessa quando o agendamento está pedindo uma.
    if (image && !message.text?.trim()) {
      const booking = await this.store.getBooking(`${message.instanceName ?? ""}:${phone}`);
      if (booking?.step !== "photo") return { status: "ignored", reason: "foto fora do agendamento" };
    }

    if (!(await this.store.allowReply(phone))) {
      return { status: "ignored", reason: "limite de respostas por minuto" };
    }

    const replyInstance = message.instanceName;

    if (route.kind === "shop") {
      return this.answerForSalon(route.barbershopId, phone, text, replyInstance, {
        image,
        audio: message.audio,
      });
    }

    // Linha compartilhada da IA: o salão vem do número do cliente.
    // Um agendamento em andamento já sabe o salão.
    const ongoing = await this.store.getBooking(`${replyInstance ?? ""}:${phone}`);
    const inQueue = await this.store.getBooking(`queue:${replyInstance ?? ""}:${phone}`);
    if (!ongoing && inQueue) {
      return this.answerForSalon(inQueue.barbershopId, phone, text, replyInstance, {
        audio: message.audio,
      });
    }
    if (ongoing) {
      return this.answerForSalon(ongoing.barbershopId, phone, text, replyInstance, {
        ongoingBooking: ongoing,
        image,
        audio: message.audio,
      });
    }

    const pending = await this.store.getSelection(phone);
    const selectedIndex = parseSelectionIndex(text);
    const chosenByName = pending ? matchSalonByName(text, pending.options) : null;

    if (pending && (selectedIndex !== null || chosenByName)) {
      const chosen = chosenByName ?? pending.options[(selectedIndex as number) - 1];
      if (!chosen) {
        await this.messenger.send(phone, buildShopClarification(pending.options), replyInstance);
        return { status: "clarify_shop", options: pending.options };
      }

      const result = await this.answerForSalon(chosen.id, phone, text, replyInstance, {
        selectionMessage: `Perfeito! Você está falando com o ${chosen.name}. Como posso te ajudar?`,
      });
      // Só limpa/persiste a escolha depois que o salão aceitou a conversa;
      // a unidade escolhida vale para as próximas mensagens (não re-pergunta).
      if (result.status === "shop_selected" || result.status === "answered") {
        await this.store.clearSelection(phone);
        await this.store.setSelectedSalon?.(phone, chosen.id);
      }
      return result;
    }

    const salons = await this.repo.resolveSalonsByPhone(phone);
    if (salons.length === 0) {
      logger.info({ phone: maskAiPhone(phone) }, "Cliente sem salão vinculado — mensagem ignorada");
      return { status: "ignored", reason: "cliente sem salão vinculado" };
    }

    // Unidade escolhida anteriormente continua valendo (sem re-listar nem
    // descartar a mensagem atual).
    const selectedId = await this.store.getSelectedSalon?.(phone);
    const previouslySelected = selectedId
      ? salons.find((salon) => salon.id === selectedId)
      : undefined;

    if (salons.length > 1 && !previouslySelected) {
      await this.store.setSelection(phone, { options: salons, createdAt: this.now().getTime() });
      await this.messenger.send(phone, buildShopClarification(salons), replyInstance);
      return { status: "clarify_shop", options: salons };
    }

    return this.answerForSalon((previouslySelected ?? salons[0]).id, phone, text, replyInstance, {
      audio: message.audio,
    });
  }

  /** Responde como um salão específico (após resolver o cliente). */
  private async answerForSalon(
    barbershopId: string,
    phone: string,
    text: string,
    replyInstance: string | undefined,
    options?: {
      selectionMessage?: string;
      ongoingBooking?: AiBooking | null;
      image?: BookingImage;
      audio?: boolean;
    }
  ): Promise<AiHandleOutcome> {
    const settings = await this.repo.getAiSettings(barbershopId);
    if (!settings || !settings.active) {
      return { status: "ignored", reason: "salão inexistente ou inativo" };
    }
    if (!settings.whatsappAiEnabled) {
      return { status: "ignored", reason: "atendente de IA desativado no salão" };
    }
    if (!(await this.hasAccess(barbershopId))) {
      return { status: "ignored", reason: "salão sem acesso ao atendente de IA" };
    }

    const context = await this.repo.getSalonContext(barbershopId);
    if (!context) return { status: "ignored", reason: "salão sem contexto" };

    const bookingKey = `${replyInstance ?? ""}:${phone}`;

    if (await this.isPausedByHuman(barbershopId, phone)) {
      await this.store.setBooking(bookingKey, null);
      // O bot fica calado, mas o que o cliente escreveu aparece no painel.
      const conversation =
        (await this.repo.findTransferredConversation?.(barbershopId, phone)) ??
        (await this.repo.findOrCreateConversation(barbershopId, phone));
      await this.repo.createMessage({
        conversationId: conversation.id,
        direction: "INBOUND",
        content: text,
      });
      await this.repo.updateConversationLastMessage(conversation.id);
      return { status: "ignored", reason: "atendimento manual em andamento" };
    }

    // Handoff humano persistente: transferida, a conversa é do atendente.
    // O bot só volta com pedido explícito ("voltar ao bot") ou pelo painel.
    if (typeof this.repo.findTransferredConversation === "function") {
      const transferred = await this.repo.findTransferredConversation(barbershopId, phone);
      if (transferred) {
        const changing =
          !isReturnToBotText(text) && (await this.wantsToChangeOpenSchedule(context, phone, text));
        if (changing && typeof this.repo.returnToBot === "function") {
          await this.repo.returnToBot(transferred.id);
          await this.store.setBooking(bookingKey, null);
        } else if (isReturnToBotText(text) && typeof this.repo.returnToBot === "function") {
          await this.repo.returnToBot(transferred.id);
          await this.store.setBooking(bookingKey, null);
          const reply = "Voltei ao atendimento automático. Como posso te ajudar?";
          await this.messenger.send(phone, reply, replyInstance);
          return {
            status: "answered",
            conversationId: transferred.id,
            intent: "greeting",
            confidence: 1,
            reply,
          };
        } else {
          await this.store.setBooking(bookingKey, null);
          await this.repo.createMessage({
            conversationId: transferred.id,
            direction: "INBOUND",
            content: text,
          });
          await this.repo.updateConversationLastMessage(transferred.id);
          // Cliente esperando: relembra o dono (no máximo um aviso por hora).
          await this.notifyHandoff(barbershopId, phone, transferred.id);
          return { status: "transferred_human", conversationId: transferred.id };
        }
      }
    }

    // O agendamento em andamento é mantido: o cliente só precisa escrever.
    if (options?.audio) {
      await this.messenger.send(phone, AUDIO_REPLY, replyInstance);
      return { status: "ignored", reason: "áudio não suportado" };
    }

    if (options?.selectionMessage) {
      const conversation = await this.repo.findOrCreateConversation(barbershopId, phone);
      await this.repo.createMessage({
        conversationId: conversation.id,
        direction: "INBOUND",
        content: text,
      });
      await this.repo.updateConversationLastMessage(conversation.id);
      await this.repo.createMessage({
        conversationId: conversation.id,
        direction: "OUTBOUND",
        content: options.selectionMessage,
        intent: "greeting",
        entities: {},
        confidence: 1,
      });
      await this.messenger.send(phone, options.selectionMessage, replyInstance);
      return {
        status: "shop_selected",
        conversationId: conversation.id,
        salonId: barbershopId,
        reply: options.selectionMessage,
      };
    }

    const ongoing =
      options?.ongoingBooking !== undefined
        ? options.ongoingBooking
        : await this.store.getBooking(bookingKey);

    // Entrada na fila: estado próprio, com o mesmo prazo do agendamento.
    const queueKey = `queue:${bookingKey}`;
    const queueState = (await this.store.getBooking(queueKey)) as unknown as QueueJoinState | null;
    const joining = await queueJoinStep(context, queueState, phone, text, this.queueJoin);
    if (queueState || joining) {
      await this.store.setBooking(queueKey, (joining?.state ?? null) as unknown as AiBooking | null);
    }
    if (joining) {
      await this.store.setBooking(bookingKey, null);
      const conversationId = await this.recordExchange(barbershopId, phone, text, joining.reply);
      await this.messenger.send(phone, joining.reply, replyInstance);
      return {
        status: "answered",
        conversationId,
        intent: "queue",
        confidence: 1,
        reply: joining.reply,
      };
    }

    // No passo de confirmação, revalidar o vínculo do cliente: vínculo
    // revogado (portal/CRM) não conclui agendamento.
    if (ongoing?.step === "confirm" && ongoing.barbershopId === barbershopId) {
      const salons = await this.repo.resolveSalonsByPhone(phone);
      if (!salons.some((salon) => salon.id === barbershopId)) {
        await this.store.setBooking(bookingKey, null);
        const processed = await this.processMessage(barbershopId, phone, text, context);
        await this.messenger.send(phone, processed.reply, replyInstance);
        if (processed.transferredToHuman) {
          await this.notifyHandoff(barbershopId, phone, processed.conversationId);
        }
        return {
          status: "answered",
          conversationId: processed.conversationId,
          intent: processed.intent,
          confidence: processed.confidence,
          reply: processed.reply,
        };
      }
    }

    // Cumpriu todos os horários: silêncio até pedir para marcar de novo.
    if (ongoing?.barbershopId !== context.id && (await this.isDormant(context, phone, text))) {
      const conversation = await this.repo.findOrCreateConversation(barbershopId, phone);
      await this.repo.createMessage({ conversationId: conversation.id, direction: "INBOUND", content: text });
      await this.repo.updateConversationLastMessage(conversation.id);
      return { status: "ignored", reason: "cliente sem horário em aberto" };
    }

    const step = await this.bookingStep(context, ongoing, phone, text, options?.image);
    if (!step && ongoing?.step === "manageBlocked") {
      await this.store.setBooking(bookingKey, null);
    }
    if (step) {
      await this.store.setBooking(bookingKey, step.booking);
      const conversationId = await this.recordExchange(barbershopId, phone, text, step.reply);
      if (step.needsHuman) {
        await this.repo.transferToHuman(conversationId);
      }
      await this.messenger.send(phone, step.reply, replyInstance);
      if (step.needsHuman) await this.notifyHandoff(barbershopId, phone, conversationId);
      return {
        status: "answered",
        conversationId,
        intent: "scheduling",
        confidence: 1,
        reply: step.reply,
      };
    }

    if (isAiAcknowledgement(text)) {
      const conversation = await this.repo.findOrCreateConversation(barbershopId, phone);
      await this.repo.createMessage({
        conversationId: conversation.id,
        direction: "INBOUND",
        content: text,
      });
      await this.repo.updateConversationLastMessage(conversation.id);
      return { status: "ignored", reason: "confirmação curta do cliente" };
    }

    const processed = await this.processMessage(barbershopId, phone, text, context);
    await this.messenger.send(phone, processed.reply, replyInstance);
    if (processed.transferredToHuman) {
      await this.notifyHandoff(barbershopId, phone, processed.conversationId);
    }
    // Segunda mensagem seguida sem entender: o dono precisa saber.
    const misses = await this.countMisses(`${barbershopId}:${phone}`, processed.intent === "unknown");
    if (misses >= 2) {
      await this.notifyHandoff(barbershopId, phone, processed.conversationId, "misunderstood");
    }

    return {
      status: "answered",
      conversationId: processed.conversationId,
      intent: processed.intent,
      confidence: processed.confidence,
      reply: processed.reply,
    };
  }

  private async wantsToChangeOpenSchedule(context: AiSalonContext, phone: string, text: string) {
    const action = detectManageAction(text);
    if ((action !== "cancel" && action !== "reschedule") || !this.booking.listAppointments) return false;
    const open = await this.booking
      .listAppointments(context.id, phone, context.timezone)
      .catch(() => []);
    return open.length > 0;
  }

  private async isDormant(context: AiSalonContext, phone: string, text: string) {
    const { intent } = detectAiIntent(text);
    if (intent === "scheduling" || intent === "queue" || intent === "human_transfer") return false;
    if (!this.booking.hasFinishedAll) return false;
    return this.booking.hasFinishedAll(context.id, phone, context.timezone).catch(() => false);
  }

  /** Passo do agendamento guiado, ou null para seguir o atendimento comum. */
  private async bookingStep(
    context: AiSalonContext,
    ongoing: AiBooking | null,
    phone: string,
    text: string,
    image?: BookingImage
  ): Promise<BookingReply | null> {
    // "cancelar" sozinho, no meio de um fluxo, é desistir dele (tratado no passo).
    const action = detectManageAction(text);
    const current = ongoing?.barbershopId === context.id ? ongoing : null;
    const bare = /^(cancelar|cancela)$/.test(normalizeAiText(text));
    if (current) {
      // Pedido bloqueado por regra do salão não prende a conversa: só o
      // pedido de atendente continua no fluxo.
      if (current.step !== "manageBlocked" || parseBookingAffirmation(text) === "human") {
        if (action && !bare) {
          const managed = await startManage(context, action, phone, this.booking);
          if (managed) return managed;
        }
        const leavingManage =
          current.step.startsWith("manage") &&
          detectAiIntent(text).intent === "scheduling" &&
          supportsGuidedBooking(context.businessSegment) &&
          (await this.booking.isBookingEnabled(context.id));
        if (leavingManage) return startBooking(context);
        return advanceBooking(current, text, phone, this.booking, this.now(), image);
      }
      }
    if (action) return startManage(context, action, phone, this.booking);
    if (
      detectAiIntent(text).intent !== "scheduling" ||
      !supportsGuidedBooking(context.businessSegment)
    ) {
      return null;
    }
    if (!(await this.booking.isBookingEnabled(context.id))) return null;
    return startBooking(context);
  }

  private async recordExchange(
    barbershopId: string,
    phone: string,
    inbound: string,
    outbound: string
  ) {
    const conversation = await this.repo.findOrCreateConversation(barbershopId, phone);
    await this.repo.createMessage({
      conversationId: conversation.id,
      direction: "INBOUND",
      content: inbound,
    });
    await this.repo.createMessage({
      conversationId: conversation.id,
      direction: "OUTBOUND",
      content: outbound,
      intent: "scheduling",
      entities: {},
      confidence: 1,
    });
    await this.repo.updateConversationLastMessage(conversation.id);
    return conversation.id;
  }

  // ─── Processamento da mensagem ─────────────────────────────────────────────

  /**
   * Persiste a mensagem, detecta a intenção e monta a resposta.
   * Usado tanto pelo webhook (que envia) quanto pelo painel/API (que devolve).
   */
  async processMessage(
    barbershopId: string,
    phone: string,
    content: string,
    context: AiSalonContext
  ): Promise<AiProcessedMessage> {
    const { intent, confidence, entities } = detectAiIntent(content);
    const escalate = shouldEscalate({ intent, confidence, entities });
    const reply = await this.buildReply(intent, context, phone, content);

    const needsHumanEarly = escalate || intent === "scheduling";
    const handledByEarly: "AI" | "HUMAN" | "HYBRID" = needsHumanEarly ? "HYBRID" : "AI";
    const resolutionEarly = escalate
      ? intent === "cancel" || intent === "reschedule"
        ? "Encaminhado ao atendente"
        : "Transferência solicitada"
      : needsHumanEarly
        ? "Resposta automática — aguardando atendente"
        : "Resposta automática";

    // Troca gravada numa transação quando o repositório suporta.
    if (typeof this.repo.createExchange === "function") {
      const { conversation, outbound } = await this.repo.createExchange({
        barbershopId,
        phone,
        inbound: content,
        outbound: { content: reply, intent, entities, confidence },
        intentLog: { handledBy: handledByEarly, resolution: resolutionEarly },
        transferToHuman: escalate,
      });
      return {
        conversationId: conversation.id,
        message: outbound,
        intent,
        confidence,
        transferredToHuman: escalate,
        handledBy: handledByEarly,
        reply,
      };
    }

    const conversation = await this.repo.findOrCreateConversation(barbershopId, phone);

    await this.repo.createMessage({
      conversationId: conversation.id,
      direction: "INBOUND",
      content,
    });

    await this.repo.updateConversationLastMessage(conversation.id);

    const aiMessage = await this.repo.createMessage({
      conversationId: conversation.id,
      direction: "OUTBOUND",
      content: reply,
      intent,
      entities,
      confidence,
    });

    const handledBy = handledByEarly;
    const resolution = resolutionEarly;

    await this.repo.createIntentLog({
      barbershopId,
      phone,
      intent,
      entities,
      confidence,
      handledBy,
      resolution,
    });

    if (escalate) {
      await this.repo.transferToHuman(conversation.id);
    }

    return {
      conversationId: conversation.id,
      message: aiMessage,
      intent,
      confidence,
      transferredToHuman: escalate,
      handledBy,
      reply,
    };
  }

  /**
   * Resposta da intenção. Cancelar/remarcar viram handoff para atendente;
   * nota fiscal, Pix, promoções, fila, fidelidade e produtos consultam dados
   * reais do salão e do próprio cliente (pelo telefone da conversa).
   * Falha na consulta nunca derruba a conversa: cai numa resposta segura.
   */
  private async buildReply(
    intent: AiIntent,
    context: AiSalonContext,
    phone: string,
    content: string
  ): Promise<string> {
    const now = this.now();
    try {
      switch (intent) {
        case "cancel":
          return cancelHandoffReply(
            context.name,
            await this.info.upcomingAppointments(context.id, phone, context.timezone)
          );
        case "reschedule":
          return rescheduleHandoffReply(
            context.name,
            await this.info.upcomingAppointments(context.id, phone, context.timezone)
          );
        case "invoice":
          return invoiceReply(await this.info.invoices(context.id, phone), context.timezone);
        case "pix":
          return pixReply(await this.info.pix(context.id, phone, now), context.timezone);
        case "promotions":
          return promotionsReply(await this.info.offers(context.id, now), context.timezone);
        case "queue":
          return queueReply(await this.info.queue(context.id, phone), context.timezone);
        case "loyalty":
          return loyaltyReply(await this.info.loyalty(context.id, phone));
        case "products":
          return productsReply(
            await this.info.products(context.id, now, context.timezone),
            content
          );
        case "pricing": {
          // "quanto custa a pomada?": se não é um serviço, pode ser um produto.
          if (matchAiService(content, context.services)) break;
          const products = await this.info.products(context.id, now, context.timezone);
          if (matchAiProducts(content, products).length > 0)
            return productsReply(products, content);
          break;
        }
        default:
          break;
      }
    } catch (err) {
      logger.error({ err, intent }, "Falha ao consultar dados para a resposta do atendente de IA");
    }
    return buildAiResponse({ intent, salon: context, message: content });
  }

  // ─── Painel / API ──────────────────────────────────────────────────────────

  /** Processa uma mensagem vinda do painel/API (sem envio ao WhatsApp). */
  async processIncomingMessage(barbershopId: string, phone: string, content: string) {
    const context = await this.repo.getSalonContext(barbershopId);
    if (!context) throw new AppError("Estabelecimento não encontrado", 404);

    const processed = await this.processMessage(barbershopId, phone, content, context);

    return {
      conversationId: processed.conversationId,
      message: processed.message,
      intent: processed.intent,
      confidence: processed.confidence,
      transferredToHuman: processed.transferredToHuman,
      handledBy: processed.handledBy,
      reply: processed.reply,
    };
  }

  // ─── Consultas ─────────────────────────────────────────────────────────────

  async listConversations(
    barbershopId: string,
    filters?: { status?: string; page?: number; limit?: number }
  ) {
    return this.repo.listByBarbershop(barbershopId, filters);
  }

  async getConversationDetail(id: string, barbershopId: string) {
    const conversation = await this.repo.findById(id);
    if (!conversation) throw new AppError("Conversa não encontrada", 404);
    if (conversation.barbershopId !== barbershopId) throw new AppError("Acesso negado", 403);

    const messages = await this.repo.getMessages(id);
    return { ...conversation, messages };
  }

  async getIntentLogs(
    barbershopId: string,
    filters?: {
      intent?: string;
      startDate?: string;
      endDate?: string;
      page?: number;
      limit?: number;
    }
  ) {
    return this.repo.getIntentLogs(barbershopId, filters);
  }

  async getIntentStats(barbershopId: string) {
    return this.repo.getIntentStats(barbershopId);
  }

  async transferToHuman(id: string, barbershopId: string) {
    const conversation = await this.repo.findById(id);
    if (!conversation) throw new AppError("Conversa não encontrada", 404);
    if (conversation.barbershopId !== barbershopId) throw new AppError("Acesso negado", 403);
    if (conversation.status !== "ACTIVE") throw new AppError("Conversa já finalizada", 400);

    return this.repo.transferToHuman(id);
  }

  /** Devolve explicitamente a conversa transferida ao atendente de IA. */
  async returnToBot(id: string, barbershopId: string) {
    const conversation = await this.repo.findById(id);
    if (!conversation) throw new AppError("Conversa não encontrada", 404);
    if (conversation.barbershopId !== barbershopId) throw new AppError("Acesso negado", 403);
    if (conversation.status !== "TRANSFERRED_TO_HUMAN")
      throw new AppError("Conversa não está com atendente", 400);
    if (typeof this.repo.returnToBot !== "function")
      throw new AppError("Retorno ao bot indisponível", 501);

    // Sem isso, uma pausa por resposta manual manteria o bot mudo por horas.
    await this.clearHumanPause(barbershopId, conversation.phone);
    return this.repo.returnToBot(id);
  }
}
