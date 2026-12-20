import type IORedis from "ioredis";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { getApiRedisConnection } from "@/shared/infra/queue/redisConnection";
import { getModuleLogger } from "@/shared/utils/logger";
import type { OwnerBotConversationState } from "./types";
import { ownerBotSafeLogError } from "./ownerBotPrivacy";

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
const OPERATION_PROCESSING = "PROCESSING";
const OPERATION_DONE = "DONE";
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
  /**
   * Reivindica uma operação: true = esta chamada adquiriu a execução.
   * Apenas um claimant pode executar a mesma operação por vez.
   */
  claimOperation?(operationId: string): Promise<boolean>;
  /** Marca a operação como concluída; a marca não volta a PROCESSING no TTL. */
  completeOperation?(operationId: string): Promise<void>;
  /** Libera uma operação em PROCESSING para permitir o retry da mesma operação. */
  releaseOperation?(operationId: string): Promise<void>;
  /** Consome a operação uma única vez: true = esta chamada consumiu. */
  consumeOperation?(operationId: string): Promise<boolean>;
  /** true = pode responder agora (anti-spam para número não vinculado). */
  allowUnlinkedReply(phone: string): Promise<boolean>;
  /** true = ainda pode executar uma ação de escrita (teto por minuto). */
  allowWriteAction(phone: string): Promise<boolean>;
  /**
   * true = ainda pode disparar um lote/mass message hoje.
   * O mesmo operationId pode repetir o gate (retry idempotente).
   */
  allowCampaign(barbershopId: string, operationId?: string): Promise<boolean>;
  /** Libera a reserva de campanha quando a operação falhou antes do envio. */
  releaseCampaign(barbershopId: string, operationId: string): Promise<void>;
}

const STATE_PREFIX = "ownerbot:state:";
const MESSAGE_PREFIX = "ownerbot:msg:";
const SPAM_PREFIX = "ownerbot:spam:";
const WRITE_PREFIX = "ownerbot:write:";
const CAMPAIGN_PREFIX = "ownerbot:campaign:";
const SELECTED_PREFIX = "ownerbot:selected:";
const OPERATION_PREFIX = "ownerbot:op:";

const OWNER_BOT_STATE_VERSION = "v1";
const OWNER_BOT_STATE_IV_BYTES = 12;
const OWNER_BOT_STATE_TAG_BYTES = 16;

/**
 * Segredo local do armazenamento efêmero. Reaproveita a chave de vínculo
 * quando existir; em desenvolvimento há um fallback explícito. A chave nunca
 * entra no Redis: dela derivamos o HMAC das chaves e a chave AES do estado.
 */
function ownerBotStoreSecret(): string {
  return (
    process.env.OWNER_BOT_LINK_SECRET?.trim() ||
    process.env.EVOLUTION_API_KEY?.trim() ||
    "owner-bot-dev-secret"
  );
}

function ownerBotStoreKey(): Buffer {
  return createHash("sha256").update(ownerBotStoreSecret()).digest();
}

/** Identificador irreversível do telefone para uso em chave Redis. */
function ownerBotRedisPhoneToken(phone: string): string {
  return createHmac("sha256", ownerBotStoreKey()).update(phone.trim()).digest("hex");
}

/**
 * Estado Redis criptografado (AES-256-GCM). O payload pode guardar o telefone
 * operacional necessário para concluir o agendamento, mas Redis nunca recebe
 * CPF/CNPJ/e-mail/telefone em texto puro. A autenticação do GCM também impede
 * que um payload adulterado seja aceito como continuação válida.
 */
function encryptOwnerBotState(state: OwnerBotConversationState): string {
  const iv = randomBytes(OWNER_BOT_STATE_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", ownerBotStoreKey(), iv, {
    authTagLength: OWNER_BOT_STATE_TAG_BYTES,
  });
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(state), "utf8"), cipher.final()]);
  return [
    OWNER_BOT_STATE_VERSION,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

function decryptOwnerBotState(payload: string): OwnerBotConversationState {
  const [version, ivPart, tagPart, ciphertextPart] = payload.split(".");
  if (version !== OWNER_BOT_STATE_VERSION || !ivPart || !tagPart || !ciphertextPart) {
    throw new Error("Formato de estado do assistente inválido");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    ownerBotStoreKey(),
    Buffer.from(ivPart, "base64url"),
    { authTagLength: OWNER_BOT_STATE_TAG_BYTES }
  );
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextPart, "base64url")),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString("utf8")) as OwnerBotConversationState;
}

/** Store em memória — usado em teste e como fallback quando o Redis cai. */
export class InMemoryOwnerBotStore implements OwnerBotStore {
  private states = new Map<string, { state: OwnerBotConversationState; storedAt: number }>();
  private messages = new Set<string>();
  /** messageId → "PROCESSING" | "DONE" com instante da marcação. */
  private processing = new Map<string, { status: "PROCESSING" | "DONE"; at: number }>();
  private selected = new Map<string, { barbershopId: string; at: number }>();
  /** operationId → status da confirmação com instante da marcação. */
  private operations = new Map<string, { status: "PROCESSING" | "DONE"; at: number }>();
  private spam = new Set<string>();
  private writes = new Map<string, number[]>();
  /** barbershopId → { operationId, at } da última campanha aceita. */
  private campaigns = new Map<string, { operationId: string; at: number }>();

  /** Limpa marcas vencidas para o fallback não crescer sem bound. */
  private prune(): void {
    const now = Date.now();
    for (const [id, entry] of this.processing) {
      const ttl =
        entry.status === "PROCESSING"
          ? PROCESSING_TTL_SECONDS * 1000
          : MESSAGE_DEDUPE_TTL_SECONDS * 1000;
      if (now - entry.at > ttl) this.processing.delete(id);
    }
    for (const [phone, entry] of this.selected) {
      if (now - entry.at > SELECTED_SHOP_TTL_SECONDS * 1000) this.selected.delete(phone);
    }
    for (const [id, entry] of this.operations) {
      if (now - entry.at > OPERATION_TTL_SECONDS * 1000) this.operations.delete(id);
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
      const ttl =
        existing.status === "PROCESSING"
          ? PROCESSING_TTL_SECONDS * 1000
          : MESSAGE_DEDUPE_TTL_SECONDS * 1000;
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

  async claimOperation(operationId: string): Promise<boolean> {
    this.prune();
    if (this.operations.has(operationId)) return false;
    this.operations.set(operationId, { status: OPERATION_PROCESSING, at: Date.now() });
    return true;
  }

  async completeOperation(operationId: string): Promise<void> {
    this.prune();
    this.operations.set(operationId, { status: OPERATION_DONE, at: Date.now() });
  }

  async releaseOperation(operationId: string): Promise<void> {
    this.prune();
    // Só uma operação ainda em processamento pode ser liberada. Uma DONE
    // permanece como marcador para não voltar a executar após a conclusão.
    if (this.operations.get(operationId)?.status === OPERATION_PROCESSING) {
      this.operations.delete(operationId);
    }
  }

  async consumeOperation(operationId: string): Promise<boolean> {
    this.prune();
    if (this.operations.has(operationId)) return false;
    this.operations.set(operationId, { status: OPERATION_DONE, at: Date.now() });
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

  async allowCampaign(barbershopId: string, operationId?: string): Promise<boolean> {
    const now = Date.now();
    const existing = this.campaigns.get(barbershopId);
    if (existing && now - existing.at <= CAMPAIGN_RATE_LIMIT_SECONDS * 1000) {
      return operationId !== undefined && existing.operationId === operationId;
    }

    this.campaigns.set(barbershopId, {
      operationId: operationId ?? `anonymous:${now}`,
      at: now,
    });
    return true;
  }

  async releaseCampaign(barbershopId: string, operationId: string): Promise<void> {
    const existing = this.campaigns.get(barbershopId);
    if (existing?.operationId === operationId) this.campaigns.delete(barbershopId);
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
      const raw = await this.client().get(`${STATE_PREFIX}${ownerBotRedisPhoneToken(phone)}`);
      if (!raw) return null;
      return decryptOwnerBotState(raw);
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao ler o estado — usando memória"
      );
      return this.fallback.getState(phone);
    }
  }

  async setState(phone: string, state: OwnerBotConversationState): Promise<void> {
    const payload = encryptOwnerBotState(state);
    try {
      await this.client().set(
        `${STATE_PREFIX}${ownerBotRedisPhoneToken(phone)}`,
        payload,
        "EX",
        STATE_TTL_SECONDS
      );
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao gravar o estado — usando memória"
      );
      await this.fallback.setState(phone, state);
    }
  }

  async clearState(phone: string): Promise<void> {
    try {
      await this.client().del(`${STATE_PREFIX}${ownerBotRedisPhoneToken(phone)}`);
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao limpar o estado — usando memória"
      );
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
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível no dedupe — usando memória"
      );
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
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao iniciar processamento — usando memória"
      );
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
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao concluir processamento — usando memória"
      );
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
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao liberar processamento — usando memória"
      );
      await this.fallback.releaseMessageProcessing(messageId);
    }
  }

  async getSelectedShop(phone: string): Promise<string | null> {
    try {
      return await this.client().get(`${SELECTED_PREFIX}${ownerBotRedisPhoneToken(phone)}`);
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao ler unidade selecionada — usando memória"
      );
      return this.fallback.getSelectedShop(phone);
    }
  }

  async setSelectedShop(phone: string, barbershopId: string): Promise<void> {
    try {
      await this.client().set(
        `${SELECTED_PREFIX}${ownerBotRedisPhoneToken(phone)}`,
        barbershopId,
        "EX",
        SELECTED_SHOP_TTL_SECONDS
      );
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao gravar unidade selecionada — usando memória"
      );
      await this.fallback.setSelectedShop(phone, barbershopId);
    }
  }

  async claimOperation(operationId: string): Promise<boolean> {
    try {
      // SET NX é atômico: apenas o primeiro claimant cria a chave.
      const result = await this.client().set(
        `${OPERATION_PREFIX}${operationId}`,
        OPERATION_PROCESSING,
        "EX",
        OPERATION_TTL_SECONDS,
        "NX"
      );
      return result !== null;
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao reivindicar operação — usando memória"
      );
      return this.fallback.claimOperation(operationId);
    }
  }

  async completeOperation(operationId: string): Promise<void> {
    try {
      // DONE substitui PROCESSING e impede um novo claim enquanto o TTL vigorar.
      await this.client().set(
        `${OPERATION_PREFIX}${operationId}`,
        OPERATION_DONE,
        "EX",
        OPERATION_TTL_SECONDS
      );
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao concluir operação — usando memória"
      );
      await this.fallback.completeOperation(operationId);
    }
  }

  async releaseOperation(operationId: string): Promise<void> {
    try {
      // Compare-and-delete via Lua: DONE nunca é removido.
      await this.client().eval(
        `if redis.call("GET", KEYS[1]) == "${OPERATION_PROCESSING}" then return redis.call("DEL", KEYS[1]) else return 0 end`,
        1,
        `${OPERATION_PREFIX}${operationId}`
      );
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao liberar operação — usando memória"
      );
      await this.fallback.releaseOperation(operationId);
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
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao consumir operação — usando memória"
      );
      return this.fallback.consumeOperation(operationId);
    }
  }

  async allowUnlinkedReply(phone: string): Promise<boolean> {
    try {
      const result = await this.client().set(
        `${SPAM_PREFIX}${ownerBotRedisPhoneToken(phone)}`,
        "1",
        "EX",
        UNLINKED_RATE_LIMIT_SECONDS,
        "NX"
      );
      return result !== null;
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível no anti-spam — usando memória"
      );
      return this.fallback.allowUnlinkedReply(phone);
    }
  }

  async allowWriteAction(phone: string): Promise<boolean> {
    try {
      const key = `${WRITE_PREFIX}${ownerBotRedisPhoneToken(phone)}`;
      const count = await this.client().incr(key);
      if (count === 1) await this.client().expire(key, WRITE_RATE_LIMIT_SECONDS);
      return count <= WRITE_RATE_LIMIT_MAX;
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível no limite de escritas — usando memória"
      );
      return this.fallback.allowWriteAction(phone);
    }
  }

  async allowCampaign(barbershopId: string, operationId?: string): Promise<boolean> {
    try {
      const owner = operationId ?? `anonymous:${Date.now()}`;
      // A chave guarda a operação que consumiu a cota. O Lua decide tudo em
      // uma única execução: uma operação diferente perde; o mesmo operationId
      // pode repetir o gate para retry idempotente.
      const result = await this.client().eval(
        `local current = redis.call("GET", KEYS[1])
if not current then
  redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[2])
  return 1
end
if ARGV[3] == "1" and current == ARGV[1] then return 1 end
return 0`,
        1,
        `${CAMPAIGN_PREFIX}${barbershopId}`,
        owner,
        CAMPAIGN_RATE_LIMIT_SECONDS,
        operationId ? "1" : "0"
      );
      return Number(result) === 1;
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível no limite de campanhas — fechando (fail-closed)"
      );
      // Sem coordenação entre instâncias não há como garantir o teto diário:
      // fecha em vez de arriscar disparo em massa duplicado.
      return false;
    }
  }

  async releaseCampaign(barbershopId: string, operationId: string): Promise<void> {
    try {
      await this.client().eval(
        `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end`,
        1,
        `${CAMPAIGN_PREFIX}${barbershopId}`,
        operationId
      );
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err) },
        "Redis indisponível ao liberar campanha — usando memória"
      );
      await this.fallback.releaseCampaign(barbershopId, operationId);
    }
  }
}

/** Store padrão (Redis com fallback em memória). */
export function createOwnerBotStore(): OwnerBotStore {
  return new RedisOwnerBotStore();
}
