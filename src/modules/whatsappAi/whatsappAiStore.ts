import type IORedis from "ioredis";
import { getApiRedisConnection } from "@/shared/infra/queue/redisConnection";
import { getModuleLogger } from "@/shared/utils/logger";
import type { AiResolvedSalon } from "./whatsappAi.types";
import type { AiBooking } from "./whatsappAiBooking";

/**
 * Estado efêmero do atendente de IA.
 *
 * Fica no Redis (com queda para memória quando o Redis cai), porque é
 * descartável: dedupe de mensagens, limite de respostas por minuto e a
 * escolha de salão pendente quando o cliente é cliente de mais de uma unidade.
 */

const logger = getModuleLogger("whatsapp-ai:store");

const SELECTION_TTL_SECONDS = 15 * 60;
const SELECTED_SALON_TTL_SECONDS = 30 * 24 * 60 * 60;
const PROCESSING_TTL_SECONDS = 5 * 60;
const MESSAGE_DEDUPE_TTL_SECONDS = 24 * 60 * 60;
const RATE_LIMIT_SECONDS = 60;
const RATE_LIMIT_MAX = 10;

const BOOKING_TTL_SECONDS = 30 * 60;
const BOOKING_PREFIX = "whatsappai:booking:";
const SELECTION_PREFIX = "whatsappai:selection:";
const SELECTED_PREFIX = "whatsappai:selected:";
const MESSAGE_PREFIX = "whatsappai:msg:";
const RATE_LIMIT_PREFIX = "whatsappai:rate:";

export type AiPendingSelection = {
  options: AiResolvedSalon[];
  createdAt: number;
};

export interface WhatsAppAiStore {
  /** true = mensagem já processada (idempotência legada). */
  markMessageSeen(messageId: string): Promise<boolean>;
  /**
   * Início de processamento: true = adquiriu a mensagem. A marca só vira
   * "concluída" em `completeMessageProcessing`; em falha,
   * `releaseMessageProcessing` libera a chave para o retry do BullMQ.
   */
  beginMessageProcessing?(messageId: string): Promise<boolean>;
  completeMessageProcessing?(messageId: string): Promise<void>;
  releaseMessageProcessing?(messageId: string): Promise<void>;
  /** Unidade escolhida pelo cliente (longa duração, sobrevive à seleção pendente). */
  getSelectedSalon?(phone: string): Promise<string | null>;
  setSelectedSalon?(phone: string, barbershopId: string): Promise<void>;
  /** true = ainda pode responder agora (teto por minuto). */
  allowReply(phone: string): Promise<boolean>;
  getSelection(phone: string): Promise<AiPendingSelection | null>;
  setSelection(phone: string, selection: AiPendingSelection): Promise<void>;
  clearSelection(phone: string): Promise<void>;
  /** Agendamento em andamento; a chave inclui a linha que recebeu a conversa. */
  getBooking(key: string): Promise<AiBooking | null>;
  setBooking(key: string, booking: AiBooking | null): Promise<void>;
}

/** Store em memória — usado em teste e como fallback quando o Redis cai. */
export class InMemoryWhatsAppAiStore implements WhatsAppAiStore {
  private messages = new Set<string>();
  private processing = new Map<string, { status: "PROCESSING" | "DONE"; at: number }>();
  private selected = new Map<string, { barbershopId: string; at: number }>();
  private rate = new Map<string, number[]>();
  private selections = new Map<string, { selection: AiPendingSelection; receivedAt: number }>();

  private prune(): void {
    const now = Date.now();
    for (const [id, entry] of this.processing) {
      const ttl = entry.status === "PROCESSING" ? PROCESSING_TTL_SECONDS * 1000 : MESSAGE_DEDUPE_TTL_SECONDS * 1000;
      if (now - entry.at > ttl) this.processing.delete(id);
    }
    for (const [phone, entry] of this.selected) {
      if (now - entry.at > SELECTED_SALON_TTL_SECONDS * 1000) this.selected.delete(phone);
    }
    if (this.messages.size > 5000) this.messages.clear();
  }

  async markMessageSeen(messageId: string): Promise<boolean> {
    if (this.messages.has(messageId)) return true;
    this.messages.add(messageId);
    return false;
  }

  async beginMessageProcessing(messageId: string): Promise<boolean> {
    this.prune();
    const existing = this.processing.get(messageId);
    if (existing) {
      const ttl = existing.status === "PROCESSING" ? PROCESSING_TTL_SECONDS * 1000 : MESSAGE_DEDUPE_TTL_SECONDS * 1000;
      if (Date.now() - existing.at <= ttl) return false;
    }
    this.processing.set(messageId, { status: "PROCESSING", at: Date.now() });
    return true;
  }

  async completeMessageProcessing(messageId: string): Promise<void> {
    this.processing.set(messageId, { status: "DONE", at: Date.now() });
  }

  async releaseMessageProcessing(messageId: string): Promise<void> {
    if (this.processing.get(messageId)?.status === "PROCESSING") {
      this.processing.delete(messageId);
    }
  }

  async getSelectedSalon(phone: string): Promise<string | null> {
    const entry = this.selected.get(phone);
    if (!entry) return null;
    if (Date.now() - entry.at > SELECTED_SALON_TTL_SECONDS * 1000) {
      this.selected.delete(phone);
      return null;
    }
    return entry.barbershopId;
  }

  async setSelectedSalon(phone: string, barbershopId: string): Promise<void> {
    this.selected.set(phone, { barbershopId, at: Date.now() });
  }

  async allowReply(phone: string): Promise<boolean> {
    const now = Date.now();
    const recent = (this.rate.get(phone) ?? []).filter(
      (timestamp) => now - timestamp < RATE_LIMIT_SECONDS * 1000
    );
    if (recent.length >= RATE_LIMIT_MAX) {
      this.rate.set(phone, recent);
      return false;
    }
    recent.push(now);
    this.rate.set(phone, recent);
    return true;
  }

  async getSelection(phone: string): Promise<AiPendingSelection | null> {
    const entry = this.selections.get(phone);
    if (!entry) return null;
    // Mesmo TTL do Redis, medido da gravação neste store.
    if (Date.now() - entry.receivedAt > SELECTION_TTL_SECONDS * 1000) {
      this.selections.delete(phone);
      return null;
    }
    return entry.selection;
  }

  async setSelection(phone: string, selection: AiPendingSelection): Promise<void> {
    this.selections.set(phone, { selection, receivedAt: Date.now() });
  }

  async clearSelection(phone: string): Promise<void> {
    this.selections.delete(phone);
  }

  private bookings = new Map<string, AiBooking>();

  async getBooking(key: string): Promise<AiBooking | null> {
    return this.bookings.get(key) ?? null;
  }

  async setBooking(key: string, booking: AiBooking | null): Promise<void> {
    if (booking) this.bookings.set(key, booking);
    else this.bookings.delete(key);
  }
}

export class RedisWhatsAppAiStore implements WhatsAppAiStore {
  private fallback = new InMemoryWhatsAppAiStore();

  constructor(private redis?: IORedis) { }

  private client(): IORedis {
    if (!this.redis) this.redis = getApiRedisConnection();
    return this.redis;
  }

  async markMessageSeen(messageId: string): Promise<boolean> {
    try {
      const result = await this.client().set(
        `${MESSAGE_PREFIX}${messageId}`,
        "1",
        "EX",
        MESSAGE_DEDUPE_TTL_SECONDS,
        "NX"
      );
      return result === null;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível no dedupe — usando memória");
      return this.fallback.markMessageSeen(messageId);
    }
  }

  async beginMessageProcessing(messageId: string): Promise<boolean> {
    try {
      const result = await this.client().set(
        `${MESSAGE_PREFIX}${messageId}`,
        "PROCESSING",
        "EX",
        PROCESSING_TTL_SECONDS,
        "NX"
      );
      return result !== null;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao iniciar processamento — usando memória");
      return this.fallback.beginMessageProcessing(messageId);
    }
  }

  async completeMessageProcessing(messageId: string): Promise<void> {
    try {
      await this.client().set(`${MESSAGE_PREFIX}${messageId}`, "DONE", "EX", MESSAGE_DEDUPE_TTL_SECONDS);
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao concluir processamento — usando memória");
      await this.fallback.completeMessageProcessing(messageId);
    }
  }

  async releaseMessageProcessing(messageId: string): Promise<void> {
    try {
      await this.client().eval(
        `if redis.call("GET", KEYS[1]) == "PROCESSING" then return redis.call("DEL", KEYS[1]) else return 0 end`,
        1,
        `${MESSAGE_PREFIX}${messageId}`
      );
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao liberar processamento — usando memória");
      await this.fallback.releaseMessageProcessing(messageId);
    }
  }

  async getSelectedSalon(phone: string): Promise<string | null> {
    try {
      return await this.client().get(`${SELECTED_PREFIX}${phone}`);
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao ler unidade selecionada — usando memória");
      return this.fallback.getSelectedSalon(phone);
    }
  }

  async setSelectedSalon(phone: string, barbershopId: string): Promise<void> {
    try {
      await this.client().set(
        `${SELECTED_PREFIX}${phone}`,
        barbershopId,
        "EX",
        SELECTED_SALON_TTL_SECONDS
      );
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao gravar unidade selecionada — usando memória");
      await this.fallback.setSelectedSalon(phone, barbershopId);
    }
  }

  async allowReply(phone: string): Promise<boolean> {
    try {
      const key = `${RATE_LIMIT_PREFIX}${phone}`;
      const count = await this.client().incr(key);
      if (count === 1) await this.client().expire(key, RATE_LIMIT_SECONDS);
      return count <= RATE_LIMIT_MAX;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível no limite de respostas — usando memória");
      return this.fallback.allowReply(phone);
    }
  }

  async getSelection(phone: string): Promise<AiPendingSelection | null> {
    try {
      const raw = await this.client().get(`${SELECTION_PREFIX}${phone}`);
      if (!raw) return null;
      return JSON.parse(raw) as AiPendingSelection;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao ler a seleção — usando memória");
      return this.fallback.getSelection(phone);
    }
  }

  async setSelection(phone: string, selection: AiPendingSelection): Promise<void> {
    try {
      await this.client().set(
        `${SELECTION_PREFIX}${phone}`,
        JSON.stringify(selection),
        "EX",
        SELECTION_TTL_SECONDS
      );
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao gravar a seleção — usando memória");
      await this.fallback.setSelection(phone, selection);
    }
  }

  async clearSelection(phone: string): Promise<void> {
    try {
      await this.client().del(`${SELECTION_PREFIX}${phone}`);
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao limpar a seleção — usando memória");
    }
    await this.fallback.clearSelection(phone);
  }

  async getBooking(key: string): Promise<AiBooking | null> {
    try {
      const raw = await this.client().get(`${BOOKING_PREFIX}${key}`);
      return raw ? (JSON.parse(raw) as AiBooking) : null;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao ler o agendamento — usando memória");
      return this.fallback.getBooking(key);
    }
  }

  async setBooking(key: string, booking: AiBooking | null): Promise<void> {
    try {
      if (booking) {
        await this.client().set(`${BOOKING_PREFIX}${key}`, JSON.stringify(booking), "EX", BOOKING_TTL_SECONDS);
      } else {
        await this.client().del(`${BOOKING_PREFIX}${key}`);
      }
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao gravar o agendamento — usando memória");
      await this.fallback.setBooking(key, booking);
    }
  }
}

/** Store padrão (Redis com fallback em memória). */
export function createWhatsAppAiStore(): WhatsAppAiStore {
  return new RedisWhatsAppAiStore();
}