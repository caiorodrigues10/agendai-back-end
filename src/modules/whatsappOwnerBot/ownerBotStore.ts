import type IORedis from "ioredis";
import { getApiRedisConnection } from "@/shared/infra/queue/redisConnection";
import { getModuleLogger } from "@/shared/utils/logger";
import type { OwnerBotConversationState } from "./types";

/**
 * Estado da conversa do assistente (Redis).
 *
 * Guardar no Redis (e não no banco) porque o estado é efêmero: some sozinho
 * depois de 15 minutos de inatividade. Se o Redis cair, o bot cai para um
 * mapa em memória — perde o contexto da conversa, mas nunca trava.
 */

const logger = getModuleLogger("owner-bot:store");

const STATE_TTL_SECONDS = 15 * 60;
const SELECTED_SHOP_TTL_SECONDS = 30 * 24 * 60 * 60;
const PROCESSING_TTL_SECONDS = 5 * 60;
const OPERATION_TTL_SECONDS = 10 * 60;
const MESSAGE_DEDUPE_TTL_SECONDS = 24 * 60 * 60;
const UNLINKED_RATE_LIMIT_SECONDS = 10 * 60;
const WRITE_RATE_LIMIT_SECONDS = 60;
const WRITE_RATE_LIMIT_MAX = 10;
const CAMPAIGN_RATE_LIMIT_SECONDS = 24 * 60 * 60;

export interface OwnerBotStore {
  getState(phone: string): Promise<OwnerBotConversationState | null>;
  setState(phone: string, state: OwnerBotConversationState): Promise<void>;
  clearState(phone: string): Promise<void>;
  /** true = mensagem já processada (idempotência legada). */
  markMessageSeen(messageId: string): Promise<boolean>;
  /**
   * Início de processamento idempotente: true = adquiriu a mensagem.
   * A marca só vira "concluída" em `completeMessageProcessing`; em falha,
   * `releaseMessageProcessing` libera a chave para o retry do BullMQ.
   */
  beginMessageProcessing?(messageId: string): Promise<boolean>;
  completeMessageProcessing?(messageId: string): Promise<void>;
  releaseMessageProcessing?(messageId: string): Promise<void>;
  /** Unidade escolhida pelo dono (longa duração, sobrevive ao TTL do estado). */
  getSelectedShop?(phone: string): Promise<string | null>;
  setSelectedShop?(phone: string, barbershopId: string): Promise<void>;
  /** Consome a operação uma única vez: true = esta chamada consumiu. */
  consumeOperation?(operationId: string): Promise<boolean>;
  /** true = pode responder agora (anti-spam para número não vinculado). */
  allowUnlinkedReply(phone: string): Promise<boolean>;
  /** true = ainda pode executar uma ação de escrita (teto por minuto). */
  allowWriteAction(phone: string): Promise<boolean>;
  /** true = ainda pode disparar um lote/mass message hoje. */
  allowCampaign(barbershopId: string): Promise<boolean>;
}

const STATE_PREFIX = "ownerbot:state:";
const MESSAGE_PREFIX = "ownerbot:msg:";
const SPAM_PREFIX = "ownerbot:spam:";
const WRITE_PREFIX = "ownerbot:write:";
const CAMPAIGN_PREFIX = "ownerbot:campaign:";
const SELECTED_PREFIX = "ownerbot:selected:";
const OPERATION_PREFIX = "ownerbot:op:";

/** Store em memória — usado em teste e como fallback quando o Redis cai. */
export class InMemoryOwnerBotStore implements OwnerBotStore {
  private states = new Map<string, { state: OwnerBotConversationState; storedAt: number }>();
  private messages = new Set<string>();
  /** messageId → "PROCESSING" | "DONE" com instante da marcação. */
  private processing = new Map<string, { status: "PROCESSING" | "DONE"; at: number }>();
  private selected = new Map<string, { barbershopId: string; at: number }>();
  private operations = new Set<string>();
  private spam = new Set<string>();
  private writes = new Map<string, number[]>();
  private campaigns = new Set<string>();

  /** Limpa marcas vencidas para o fallback não crescer sem bound. */
  private prune(): void {
    const now = Date.now();
    for (const [id, entry] of this.processing) {
      const ttl = entry.status === "PROCESSING" ? PROCESSING_TTL_SECONDS * 1000 : MESSAGE_DEDUPE_TTL_SECONDS * 1000;
      if (now - entry.at > ttl) this.processing.delete(id);
    }
    for (const [phone, entry] of this.selected) {
      if (now - entry.at > SELECTED_SHOP_TTL_SECONDS * 1000) this.selected.delete(phone);
    }
    if (this.messages.size > 5000) this.messages.clear();
  }

  async getState(phone: string): Promise<OwnerBotConversationState | null> {
    const entry = this.states.get(phone);
    if (!entry) return null;
    // Mesmo TTL do Redis, medido da gravação neste store (o relógio do
    // serviço pode diferir do relógio real em testes com `now` injetado).
    if (Date.now() - entry.storedAt > STATE_TTL_SECONDS * 1000) {
      this.states.delete(phone);
      return null;
    }
    return entry.state;
  }

  async setState(phone: string, state: OwnerBotConversationState): Promise<void> {
    this.states.set(phone, { state, storedAt: Date.now() });
  }

  async clearState(phone: string): Promise<void> {
    this.states.delete(phone);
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
    // Só libera quem ainda está PROCESSING: concluída não volta.
    if (this.processing.get(messageId)?.status === "PROCESSING") {
      this.processing.delete(messageId);
    }
  }

  async getSelectedShop(phone: string): Promise<string | null> {
    const entry = this.selected.get(phone);
    if (!entry) return null;
    if (Date.now() - entry.at > SELECTED_SHOP_TTL_SECONDS * 1000) {
      this.selected.delete(phone);
      return null;
    }
    return entry.barbershopId;
  }

  async setSelectedShop(phone: string, barbershopId: string): Promise<void> {
    this.selected.set(phone, { barbershopId, at: Date.now() });
  }

  async consumeOperation(operationId: string): Promise<boolean> {
    if (this.operations.has(operationId)) return false;
    this.operations.add(operationId);
    return true;
  }

  async allowUnlinkedReply(phone: string): Promise<boolean> {
    if (this.spam.has(phone)) return false;
    this.spam.add(phone);
    return true;
  }

  async allowWriteAction(phone: string): Promise<boolean> {
    const now = Date.now();
    const recent = (this.writes.get(phone) ?? []).filter(
      (timestamp) => now - timestamp < WRITE_RATE_LIMIT_SECONDS * 1000
    );
    if (recent.length >= WRITE_RATE_LIMIT_MAX) {
      this.writes.set(phone, recent);
      return false;
    }
    recent.push(now);
    this.writes.set(phone, recent);
    return true;
  }

  async allowCampaign(barbershopId: string): Promise<boolean> {
    if (this.campaigns.has(barbershopId)) return false;
    this.campaigns.add(barbershopId);
    return true;
  }
}

export class RedisOwnerBotStore implements OwnerBotStore {
  private fallback = new InMemoryOwnerBotStore();

  constructor(private redis?: IORedis) {}

  private client(): IORedis {
    if (!this.redis) this.redis = getApiRedisConnection();
    return this.redis;
  }

  async getState(phone: string): Promise<OwnerBotConversationState | null> {
    try {
      const raw = await this.client().get(`${STATE_PREFIX}${phone}`);
      if (!raw) return null;
      return JSON.parse(raw) as OwnerBotConversationState;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao ler o estado — usando memória");
      return this.fallback.getState(phone);
    }
  }

  async setState(phone: string, state: OwnerBotConversationState): Promise<void> {
    const payload = JSON.stringify(state);
    try {
      await this.client().set(`${STATE_PREFIX}${phone}`, payload, "EX", STATE_TTL_SECONDS);
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao gravar o estado — usando memória");
      await this.fallback.setState(phone, state);
    }
  }

  async clearState(phone: string): Promise<void> {
    try {
      await this.client().del(`${STATE_PREFIX}${phone}`);
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao limpar o estado — usando memória");
    }
    await this.fallback.clearState(phone);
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
      if (result === null) return true;
      return false;
    } catch (err) {
      // Sem Redis, o dedupe vira local ao processo: a mesma reentrega não é
      // processada duas vezes (o risco de duplicar uma ação cai).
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
      await this.client().set(
        `${MESSAGE_PREFIX}${messageId}`,
        "DONE",
        "EX",
        MESSAGE_DEDUPE_TTL_SECONDS
      );
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao concluir processamento — usando memória");
      await this.fallback.completeMessageProcessing(messageId);
    }
  }

  async releaseMessageProcessing(messageId: string): Promise<void> {
    try {
      // Libera só se ainda estiver PROCESSING (compare-and-delete via Lua).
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

  async getSelectedShop(phone: string): Promise<string | null> {
    try {
      return await this.client().get(`${SELECTED_PREFIX}${phone}`);
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao ler unidade selecionada — usando memória");
      return this.fallback.getSelectedShop(phone);
    }
  }

  async setSelectedShop(phone: string, barbershopId: string): Promise<void> {
    try {
      await this.client().set(
        `${SELECTED_PREFIX}${phone}`,
        barbershopId,
        "EX",
        SELECTED_SHOP_TTL_SECONDS
      );
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao gravar unidade selecionada — usando memória");
      await this.fallback.setSelectedShop(phone, barbershopId);
    }
  }

  async consumeOperation(operationId: string): Promise<boolean> {
    try {
      const result = await this.client().set(
        `${OPERATION_PREFIX}${operationId}`,
        "1",
        "EX",
        OPERATION_TTL_SECONDS,
        "NX"
      );
      return result !== null;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao consumir operação — usando memória");
      return this.fallback.consumeOperation(operationId);
    }
  }

  async allowUnlinkedReply(phone: string): Promise<boolean> {
    try {
      const result = await this.client().set(
        `${SPAM_PREFIX}${phone}`,
        "1",
        "EX",
        UNLINKED_RATE_LIMIT_SECONDS,
        "NX"
      );
      return result !== null;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível no anti-spam — usando memória");
      return this.fallback.allowUnlinkedReply(phone);
    }
  }

  async allowWriteAction(phone: string): Promise<boolean> {
    try {
      const key = `${WRITE_PREFIX}${phone}`;
      const count = await this.client().incr(key);
      if (count === 1) await this.client().expire(key, WRITE_RATE_LIMIT_SECONDS);
      return count <= WRITE_RATE_LIMIT_MAX;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível no limite de escritas — usando memória");
      return this.fallback.allowWriteAction(phone);
    }
  }

  async allowCampaign(barbershopId: string): Promise<boolean> {
    try {
      const result = await this.client().set(
        `${CAMPAIGN_PREFIX}${barbershopId}`,
        "1",
        "EX",
        CAMPAIGN_RATE_LIMIT_SECONDS,
        "NX"
      );
      return result !== null;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível no limite de campanhas — usando memória");
      return this.fallback.allowCampaign(barbershopId);
    }
  }
}

/** Store padrão (Redis com fallback em memória). */
export function createOwnerBotStore(): OwnerBotStore {
  return new RedisOwnerBotStore();
}
