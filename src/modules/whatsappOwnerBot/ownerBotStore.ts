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
const OPERATION_TTL_SECONDS = 15 * 60;
const MESSAGE_DEDUPE_TTL_SECONDS = 24 * 60 * 60;
const UNLINKED_RATE_LIMIT_SECONDS = 10 * 60;
const WRITE_RATE_LIMIT_SECONDS = 60;
const WRITE_RATE_LIMIT_MAX = 10;
const CAMPAIGN_RATE_LIMIT_SECONDS = 26 * 60 * 60;

export type OwnerBotCampaignScope = {
  barbershopId: string;
  /** Dia local do salão (YYYY-MM-DD). */
  dayKey: string;
  /** TTL apenas para limpeza da chave; a troca de dia já ocorre pelo dayKey. */
  ttlSeconds: number;
};

export type OwnerBotExecutionReservation =
  | { status: "ACQUIRED" }
  | { status: "DUPLICATE" }
  | { status: "CAMPAIGN_LIMIT" };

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
  /**
   * Reserva a operação e, opcionalmente, a cota de campanha numa única
   * operação atômica. `DUPLICATE` = a operação já foi reservada;
   * `CAMPAIGN_LIMIT` = a cota do dia já pertence a outra operação.
   */
  reserveExecution(
    operationId: string,
    campaign?: OwnerBotCampaignScope
  ): Promise<OwnerBotExecutionReservation>;
  /** Consome a operação uma única vez: true = esta chamada consumiu. */
  consumeOperation?(operationId: string): Promise<boolean>;
  /** Libera uma reserva quando a execução falhou antes de concluir. */
  releaseOperation?(operationId: string): Promise<void>;
  /** true = pode responder agora (anti-spam para número não vinculado). */
  allowUnlinkedReply(phone: string): Promise<boolean>;
  /** true = ainda pode executar uma ação de escrita (teto por minuto). */
  allowWriteAction(phone: string): Promise<boolean>;
  /** true = ainda pode disparar um lote/mass message hoje. */
  allowCampaign(barbershopId: string): Promise<boolean>;
  /**
   * Libera a reserva de campanha quando o disparo não chegou a acontecer.
   * Quando `reservationToken` é informado, só remove a chave que pertence
   * à mesma operação.
   */
  releaseCampaign?(
    barbershopId: string,
    options?: { dayKey?: string; reservationToken?: string }
  ): Promise<void>;
}

const STATE_PREFIX = "ownerbot:state:";
const MESSAGE_PREFIX = "ownerbot:msg:";
const SPAM_PREFIX = "ownerbot:spam:";
const WRITE_PREFIX = "ownerbot:write:";
const CAMPAIGN_PREFIX = "ownerbot:campaign:";
const SELECTED_PREFIX = "ownerbot:selected:";
const OPERATION_PREFIX = "ownerbot:op:";

/**
 * Reserva atômica da operação + cota de campanha. O script só grava a
 * operação depois de confirmar que a cota está livre; qualquer erro do Redis
 * deixa a chamada sem reserva utilizável e a escrita falha fechada.
 */
const RESERVE_EXECUTION_SCRIPT = `
if redis.call("EXISTS", KEYS[1]) == 1 then
  return 0
end
if #KEYS > 1 and redis.call("EXISTS", KEYS[2]) == 1 then
  return 2
end
redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[2])
if #KEYS > 1 then
  redis.call("SET", KEYS[2], ARGV[1], "EX", ARGV[3])
end
return 1
`;

const RELEASE_OPERATION_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

const RELEASE_CAMPAIGN_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

/** Store em memória — usado em teste e como fallback quando o Redis cai. */
export class InMemoryOwnerBotStore implements OwnerBotStore {
  private states = new Map<string, { state: OwnerBotConversationState; storedAt: number }>();
  private messages = new Set<string>();
  /** messageId → "PROCESSING" | "DONE" com instante da marcação. */
  private processing = new Map<string, { status: "PROCESSING" | "DONE"; at: number }>();
  private selected = new Map<string, { barbershopId: string; at: number }>();
  private operations = new Map<string, { at: number; token: string }>();
  private spam = new Set<string>();
  private writes = new Map<string, number[]>();
  private campaigns = new Map<string, { at: number; ttlSeconds: number; token: string }>();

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
    for (const [operationId, entry] of this.operations) {
      if (now - entry.at > OPERATION_TTL_SECONDS * 1000) {
        this.operations.delete(operationId);
      }
    }
    for (const [key, entry] of this.campaigns) {
      if (now - entry.at > entry.ttlSeconds * 1000) this.campaigns.delete(key);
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

  async reserveExecution(
    operationId: string,
    campaign?: OwnerBotCampaignScope
  ): Promise<OwnerBotExecutionReservation> {
    this.prune();
    if (this.operations.has(operationId)) return { status: "DUPLICATE" };

    const campaignKey = campaign
      ? `${campaign.barbershopId}:${campaign.dayKey}`
      : undefined;
    if (campaignKey && this.campaigns.has(campaignKey)) {
      return { status: "CAMPAIGN_LIMIT" };
    }

    this.operations.set(operationId, { at: Date.now(), token: operationId });
    if (campaign && campaignKey) {
      this.campaigns.set(campaignKey, {
        at: Date.now(),
        ttlSeconds: campaign.ttlSeconds,
        token: operationId,
      });
    }
    return { status: "ACQUIRED" };
  }

  async consumeOperation(operationId: string): Promise<boolean> {
    this.prune();
    if (this.operations.has(operationId)) return false;
    this.operations.set(operationId, { at: Date.now(), token: operationId });
    return true;
  }

  async releaseOperation(operationId: string): Promise<void> {
    this.operations.delete(operationId);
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
    this.prune();
    if (this.campaigns.has(barbershopId)) return false;
    this.campaigns.set(barbershopId, {
      at: Date.now(),
      ttlSeconds: CAMPAIGN_RATE_LIMIT_SECONDS,
      token: "legacy",
    });
    return true;
  }

  async releaseCampaign(
    barbershopId: string,
    options?: { dayKey?: string; reservationToken?: string }
  ): Promise<void> {
    const key = options?.dayKey ? `${barbershopId}:${options.dayKey}` : barbershopId;
    const entry = this.campaigns.get(key);
    if (!entry) return;
    if (options?.reservationToken && entry.token !== options.reservationToken) return;
    this.campaigns.delete(key);
  }
}

export class RedisOwnerBotStore implements OwnerBotStore {
  private fallback = new InMemoryOwnerBotStore();
  /** Limpezas feitas durante uma indisponibilidade do Redis. */
  private clearedAt = new Map<string, number>();

  constructor(private redis?: IORedis) {}

  private pruneClearedAt(): void {
    const cutoff = Date.now() - STATE_TTL_SECONDS * 1000;
    for (const [phone, at] of this.clearedAt) {
      if (at < cutoff) this.clearedAt.delete(phone);
    }
  }

  private client(): IORedis {
    if (!this.redis) this.redis = getApiRedisConnection();
    return this.redis;
  }

  private campaignKey(barbershopId: string, dayKey?: string): string {
    return `${CAMPAIGN_PREFIX}${barbershopId}${dayKey ? `:${dayKey}` : ""}`;
  }

  async getState(phone: string): Promise<OwnerBotConversationState | null> {
    this.pruneClearedAt();
    try {
      const raw = await this.client().get(`${STATE_PREFIX}${phone}`);
      const redisState = raw ? (JSON.parse(raw) as OwnerBotConversationState) : null;
      const fallbackState = await this.fallback.getState(phone);
      const clearedAt = this.clearedAt.get(phone);

      // Uma limpeza feita durante uma queda do Redis precisa vencer a cópia
      // antiga quando o Redis voltar. Um estado gravado depois da limpeza
      // representa o estado real e pode sincronizar o Redis.
      if (clearedAt !== undefined) {
        if (fallbackState && fallbackState.updatedAt > clearedAt) {
          await this.client().set(
            `${STATE_PREFIX}${phone}`,
            JSON.stringify(fallbackState),
            "EX",
            STATE_TTL_SECONDS
          );
          this.clearedAt.delete(phone);
          return fallbackState;
        }
        if (!redisState || redisState.updatedAt <= clearedAt) {
          await this.client().del(`${STATE_PREFIX}${phone}`);
          this.clearedAt.delete(phone);
          await this.fallback.clearState(phone);
          return null;
        }
        this.clearedAt.delete(phone);
      }

      // O fallback é apenas uma cópia local. Se ele estiver mais novo (por
      // exemplo, gravado durante uma queda do Redis), ele representa o
      // estado real da conversa e substitui a cópia antiga do Redis.
      if (fallbackState && (!redisState || fallbackState.updatedAt > redisState.updatedAt)) {
        await this.client().set(
          `${STATE_PREFIX}${phone}`,
          JSON.stringify(fallbackState),
          "EX",
          STATE_TTL_SECONDS
        );
        return fallbackState;
      }
      if (redisState) await this.fallback.setState(phone, redisState);
      return redisState;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao ler o estado — usando memória");
      return this.fallback.getState(phone);
    }
  }

  async setState(phone: string, state: OwnerBotConversationState): Promise<void> {
    this.pruneClearedAt();
    const payload = JSON.stringify(state);
    let persisted = false;
    try {
      await this.client().set(`${STATE_PREFIX}${phone}`, payload, "EX", STATE_TTL_SECONDS);
      persisted = true;
      const clearedAt = this.clearedAt.get(phone);
      if (clearedAt === undefined || state.updatedAt > clearedAt) this.clearedAt.delete(phone);
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao gravar o estado — usando memória");
    }
    // Espelha sempre: uma queda posterior não pode apagar a continuação.
    await this.fallback.setState(phone, state);
    if (!persisted) {
      // A limpeza continua valendo até o estado novo chegar ao Redis.
      const clearedAt = this.clearedAt.get(phone);
      if (clearedAt !== undefined && state.updatedAt <= clearedAt) {
        await this.fallback.clearState(phone);
      }
    }
  }

  async clearState(phone: string): Promise<void> {
    this.pruneClearedAt();
    try {
      await this.client().del(`${STATE_PREFIX}${phone}`);
      this.clearedAt.delete(phone);
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao limpar o estado — usando memória");
      this.clearedAt.set(phone, Date.now());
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

  async reserveExecution(
    operationId: string,
    campaign?: OwnerBotCampaignScope
  ): Promise<OwnerBotExecutionReservation> {
    try {
      const operationKey = `${OPERATION_PREFIX}${operationId}`;
      let result: number;
      if (campaign) {
        const campaignKey = this.campaignKey(campaign.barbershopId, campaign.dayKey);
        result = Number(
          await this.client().eval(
            RESERVE_EXECUTION_SCRIPT,
            2,
            operationKey,
            campaignKey,
            operationId,
            OPERATION_TTL_SECONDS,
            campaign.ttlSeconds
          )
        );
      } else {
        result = Number(
          await this.client().eval(
            RESERVE_EXECUTION_SCRIPT,
            1,
            operationKey,
            operationId,
            OPERATION_TTL_SECONDS
          )
        );
      }
      if (result === 0) return { status: "DUPLICATE" };
      if (result === 2) return { status: "CAMPAIGN_LIMIT" };
      return { status: "ACQUIRED" };
    } catch (err) {
      // A reserva precisa coordenar workers/instâncias. O fallback local
      // permitiria a mesma operação ou o mesmo broadcast em dois workers.
      logger.warn({ err }, "Redis indisponível ao reservar execução — escrita bloqueada");
      throw err;
    }
  }

  async consumeOperation(operationId: string): Promise<boolean> {
    try {
      const result = await this.client().set(
        `${OPERATION_PREFIX}${operationId}`,
        operationId,
        "EX",
        OPERATION_TTL_SECONDS,
        "NX"
      );
      return result !== null;
    } catch (err) {
      // Escritas falham fechadas sem Redis: o fallback local não coordena
      // várias instâncias e permitiria a mesma operação em dois workers.
      logger.warn({ err }, "Redis indisponível ao reservar operação — escrita bloqueada");
      throw err;
    }
  }

  async releaseOperation(operationId: string): Promise<void> {
    try {
      await this.client().eval(
        RELEASE_OPERATION_SCRIPT,
        1,
        `${OPERATION_PREFIX}${operationId}`,
        operationId
      );
      await this.fallback.releaseOperation(operationId);
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao liberar operação");
      await this.fallback.releaseOperation(operationId);
      // O caller precisa saber que a reserva Redis pode continuar ativa.
      throw err;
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
        this.campaignKey(barbershopId),
        "legacy",
        "EX",
        CAMPAIGN_RATE_LIMIT_SECONDS,
        "NX"
      );
      return result !== null;
    } catch (err) {
      // A cota de broadcast precisa coordenar workers/instâncias. O fallback
      // local permitiria mais de um disparo quando o Redis estiver fora.
      logger.warn({ err }, "Redis indisponível no limite de campanhas — disparo bloqueado");
      throw err;
    }
  }

  async releaseCampaign(
    barbershopId: string,
    options?: { dayKey?: string; reservationToken?: string }
  ): Promise<void> {
    const key = this.campaignKey(barbershopId, options?.dayKey);
    try {
      if (options?.reservationToken) {
        await this.client().eval(
          RELEASE_CAMPAIGN_SCRIPT,
          1,
          key,
          options.reservationToken
        );
      } else {
        await this.client().del(key);
      }
      await this.fallback.releaseCampaign(barbershopId, options);
    } catch (err) {
      logger.warn({ err }, "Redis indisponível ao liberar campanha");
      await this.fallback.releaseCampaign(barbershopId, options);
      throw err;
    }
  }
}

/** Store padrão (Redis com fallback em memória). */
export function createOwnerBotStore(): OwnerBotStore {
  return new RedisOwnerBotStore();
}
