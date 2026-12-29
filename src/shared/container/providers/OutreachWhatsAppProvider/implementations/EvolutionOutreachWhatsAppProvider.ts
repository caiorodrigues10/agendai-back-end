/**
 * Implementação Evolution API da porta IOutreachWhatsAppProvider.
 *
 * A instância de divulgação é DEDICADA (EVOLUTION_OUTREACH_INSTANCE_NAME) e
 * separada da instância da plataforma e da IA: se o número for banido, o resto
 * continua funcionando. Use um chip exclusivo.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import {
  extractPairingCode,
  extractQrBase64,
  isEvolutionServerConfigured,
  sendWhatsAppMediaDetailed,
  sendWhatsAppMessageDetailed,
} from "@/shared/services/evolutionApiService";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { getOutreachConfig } from "@/modules/outreach/services/outreachConfig";
import { getOutreachSettings, recordPhotoFailure } from "@/modules/outreach/services/outreachSettings";
import { hasOwnNumber, instanceNameFor } from "@/modules/outreach/services/outreachNumbers";
import { recordAttempt } from "@/modules/outreach/services/attemptLog";
import { reportError } from "@/modules/outreach/services/errorLog";
import type {
  IOutreachInstanceStatus,
  IProvisionOutreachInstanceResult,
} from "@/modules/outreach/dtos/IOutreachDTO";
import type {
  IOutreachSendInput,
  IOutreachWhatsAppProvider,
  OutreachDelivery,
  OutreachSendOutcome,
} from "../IOutreachWhatsAppProvider";

const logger = getModuleLogger("outreach:provider");
const SEND_SLOT_KEY = "outreach:send-slot";
/** Cada número tem seu próprio intervalo entre envios. */
const slotKey = async (category?: string) =>
  (await hasOwnNumber(category)) ? `${SEND_SLOT_KEY}:${category}` : SEND_SLOT_KEY;

function baseUrl(): string {
  const url = process.env.EVOLUTION_API_URL?.trim()?.replace(/\/+$/, "");
  if (!url) throw new AppError("Evolution API não configurada (EVOLUTION_API_URL)", 503);
  return url;
}

function apiKey(): string {
  const key = process.env.EVOLUTION_API_KEY?.trim();
  if (!key) throw new AppError("Evolution API não configurada (EVOLUTION_API_KEY)", 503);
  return key;
}

async function requireInstanceName(category?: string): Promise<string> {
  const name = await instanceNameFor(category);
  if (!name) {
    throw new AppError(
      "Instância de divulgação não configurada (EVOLUTION_OUTREACH_INSTANCE_NAME)",
      503,
      undefined,
      "OUTREACH_INSTANCE_NOT_CONFIGURED"
    );
  }
  return name;
}

function webhookUrl(): string | null {
  const explicit = process.env.OUTREACH_WEBHOOK_URL?.trim();
  if (explicit) return explicit;
  const publicApi = process.env.PUBLIC_API_URL?.trim()?.replace(/\/+$/, "");
  if (!publicApi) return null;
  return `${publicApi.replace(/\/api$/, "")}/api/webhooks/evolution/outreach`;
}

function webhookConfig(): Record<string, unknown> | null {
  const url = webhookUrl();
  const secret = process.env.EVOLUTION_WEBHOOK_SECRET?.trim();
  if (!url || !secret) return null;
  return {
    enabled: true,
    url,
    byEvents: false,
    base64: false,
    headers: { "x-webhook-secret": secret },
    events: ["MESSAGES_UPSERT", "MESSAGES_UPDATE", "CONNECTION_UPDATE"],
  };
}

async function rawEvolutionCall(
  path: string,
  init: RequestInit = {},
  timeoutMs = 15_000
): Promise<{ ok: boolean; status: number; json: unknown }> {
  const res = await fetch(`${baseUrl()}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      apikey: apiKey(),
      ...(init.headers as Record<string, string> | undefined),
    },
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text().catch(() => "");
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
  }
  return { ok: res.ok, status: res.status, json };
}

/** Toda falha da Evolution aparece no painel. */
async function evolutionCall(path: string, init: RequestInit = {}, timeoutMs = 15_000) {
  const route = path.split("/").slice(0, 3).join("/");
  try {
    const result = await rawEvolutionCall(path, init, timeoutMs);
    // Instância ainda não criada (404 no estado) e "já existe" na criação são esperados.
    const expected = (result.status === 404 && route !== "/message") || (route === "/instance/create" && [403, 409].includes(result.status));
    if (!result.ok && !expected) await reportError("evolution", `${route} respondeu ${result.status}: ${JSON.stringify(result.json).slice(0, 800)}`);
    return result;
  } catch (err) {
    await reportError("evolution", `${route} sem resposta: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
}

const withDetail = (error: string, detail?: string) => (detail ? `${error}: ${detail}` : error);

/** O formato muda entre versões da Evolution: lista paginada ou lista simples. */
function messagePage(json: unknown): { records: unknown[]; pages?: number } | null {
  if (Array.isArray(json)) return { records: json };
  const page = (json as { messages?: { records?: unknown; pages?: number } } | null)?.messages;
  return page && Array.isArray(page.records) ? { records: page.records, pages: page.pages } : null;
}

const followUpKey = (leadId: string) => `outreach:follow-up:${leadId}`;

/** Arte da divulgação: vai anexada ao WhatsApp, nunca como link. */
export async function loadPresentationImage(): Promise<string | null> {
  try {
    return await readFile(path.join(process.cwd(), "assets", "divulgacao", "apresentacao.png"), "base64");
  } catch (err) {
    logger.warn({ err }, "Imagem de apresentação não encontrada");
    return null;
  }
}

export class EvolutionOutreachWhatsAppProvider implements IOutreachWhatsAppProvider {
  // ─── Instância ─────────────────────────────────────────────────────────────

  async getInstanceStatus(category?: string): Promise<IOutreachInstanceStatus> {
    const instanceName = await instanceNameFor(category);
    const url = webhookUrl();
    if (!instanceName || !isEvolutionServerConfigured()) {
      return { configured: false, instanceName, state: "unreachable", webhookUrl: url };
    }
    try {
      const res = await evolutionCall(`/instance/connectionState/${encodeURIComponent(instanceName)}`);
      if (!res.ok) {
        // 404 = a instância ainda não foi criada
        return {
          configured: true,
          instanceName,
          state: res.status === 404 ? "close" : "unreachable",
          webhookUrl: url,
        };
      }
      const body = res.json as { instance?: { state?: unknown }; state?: unknown } | null;
      const value = String(body?.instance?.state ?? body?.state ?? "").toLowerCase();
      const state = value === "open" || value === "connecting" || value === "close" ? value : "unreachable";
      return { configured: true, instanceName, state, webhookUrl: url };
    } catch (err) {
      logger.warn({ err }, "Evolution inacessível ao consultar instância de divulgação");
      return { configured: true, instanceName, state: "unreachable", webhookUrl: url };
    }
  }

  async provisionInstance(
    opts: { phoneNumber?: string; replacePending?: boolean; category?: string } = {}
  ): Promise<IProvisionOutreachInstanceResult> {
    const instanceName = await requireInstanceName(opts.category);
    const platformName = process.env.EVOLUTION_INSTANCE_NAME?.trim();
    const aiName = process.env.EVOLUTION_AI_INSTANCE_NAME?.trim();
    if (instanceName === platformName || instanceName === aiName) {
      throw new AppError(
        "A instância de divulgação precisa ser DIFERENTE da instância da plataforma e da IA",
        409,
        undefined,
        "OUTREACH_INSTANCE_NOT_ISOLATED"
      );
    }

    const phoneNumber = opts.phoneNumber?.replace(/\D/g, "") || undefined;
    const current = await this.getInstanceStatus(opts.category);
    if (current.state === "unreachable") {
      throw new AppError("Evolution indisponível. Aguarde e verifique a conexão novamente.", 503);
    }
    if (current.state === "open") {
      if (phoneNumber) throw new AppError("O WhatsApp já está conectado. Desconecte antes de trocar o número.", 409);
      const webhookRegistered = await this.applyWebhook(instanceName);
      return { instanceName, state: "open", qrBase64: null, pairingCode: null, webhookRegistered };
    }
    if (opts.replacePending && phoneNumber) {
      const removed = await evolutionCall(
        `/instance/delete/${encodeURIComponent(instanceName)}`,
        { method: "DELETE" },
        25_000
      );
      if (!removed.ok && removed.status !== 404) {
        throw new AppError("Não foi possível reiniciar a conexão anterior. Tente novamente.", 502);
      }
    }
    const createBody: Record<string, unknown> = {
      instanceName,
      qrcode: !phoneNumber,
      integration: "WHATSAPP-BAILEYS",
      rejectCall: true,
      msgCall: "Esta linha só envia mensagens. Fale com a gente pelo app.",
      groupsIgnore: true,
      alwaysOnline: false,
      readMessages: false,
      readStatus: false,
      syncFullHistory: false,
    };
    if (phoneNumber) createBody.number = phoneNumber;
    const webhook = webhookConfig();
    if (webhook) createBody.webhook = webhook;

    let created = await evolutionCall(
      "/instance/create",
      { method: "POST", body: JSON.stringify(createBody) },
      25_000
    );
    if (opts.replacePending && phoneNumber && (created.status === 403 || created.status === 409)) {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      created = await evolutionCall(
        "/instance/create",
        { method: "POST", body: JSON.stringify(createBody) },
        25_000
      );
    }
    // 403/409: a instância já existe — segue para reconectar e registrar o webhook.
    if (!created.ok && (opts.replacePending || (created.status !== 403 && created.status !== 409))) {
      throw new AppError("Não foi possível criar a instância de divulgação", 502);
    }

    const webhookRegistered = await this.applyWebhook(instanceName);

    const status = await this.getInstanceStatus(opts.category);
    if (status.state === "unreachable") {
      throw new AppError("Não foi possível confirmar o estado do WhatsApp. Verifique a conexão novamente.", 503);
    }
    if (status.state === "open") {
      return { instanceName, state: "open", qrBase64: null, pairingCode: null, webhookRegistered };
    }

    const connectPath = phoneNumber
      ? `/instance/connect/${encodeURIComponent(instanceName)}?number=${encodeURIComponent(phoneNumber)}`
      : `/instance/connect/${encodeURIComponent(instanceName)}`;

    let qrBase64: string | null = extractQrBase64(created.json);
    let pairingCode: string | null = extractPairingCode(created.json);
    for (let attempt = 0; attempt < 4 && !qrBase64 && !pairingCode; attempt++) {
      const connect = await evolutionCall(connectPath, {}, 25_000);
      if (connect.ok) {
        qrBase64 = extractQrBase64(connect.json);
        pairingCode = extractPairingCode(connect.json);
      }
      if (!qrBase64 && !pairingCode) await new Promise((resolve) => setTimeout(resolve, 2_000));
    }

    return { instanceName, state: status.state, qrBase64, pairingCode, webhookRegistered };
  }

  private async applyWebhook(instanceName: string): Promise<boolean> {
    const webhook = webhookConfig();
    if (!webhook) {
      logger.warn(
        {},
        "Webhook de divulgação não configurado (PUBLIC_API_URL/OUTREACH_WEBHOOK_URL ou EVOLUTION_WEBHOOK_SECRET ausente) — o descadastro por 'SAIR' não será recebido"
      );
      return false;
    }
    const res = await evolutionCall(`/webhook/set/${encodeURIComponent(instanceName)}`, {
      method: "POST",
      body: JSON.stringify({ webhook }),
    });
    if (!res.ok) logger.warn({ status: res.status, instanceName }, "Falha ao registrar webhook da divulgação");
    return res.ok;
  }

  /** A Evolution está mesmo entregando as respostas para esta API? null = não deu para saber. */
  async isWebhookOk(category?: string): Promise<boolean | null> {
    try {
      const expected = webhookConfig();
      if (!expected) return false;
      const instanceName = await requireInstanceName(category);
      const res = await evolutionCall(`/webhook/find/${encodeURIComponent(instanceName)}`, {}, 5_000);
      if (!res.ok) return null;
      const found = res.json as { enabled?: boolean; url?: string; events?: string[] } | null;
      const ok = Boolean(
        found?.enabled &&
          found.url === expected.url &&
          found.events?.includes("MESSAGES_UPSERT") &&
          found.events?.includes("MESSAGES_UPDATE")
      );
      // Números já conectados ganham o aviso de conexão sem precisar reconectar.
      if (ok && !found?.events?.includes("CONNECTION_UPDATE")) await this.applyWebhook(instanceName);
      return ok;
    } catch {
      return null;
    }
  }

  async fetchQr(category?: string): Promise<string | null> {
    const instanceName = await requireInstanceName(category);
    const res = await evolutionCall(`/instance/connect/${encodeURIComponent(instanceName)}`, {}, 25_000);
    return res.ok ? extractQrBase64(res.json) : null;
  }

  async logout(category?: string): Promise<void> {
    const instanceName = await requireInstanceName(category);
    await evolutionCall(`/instance/logout/${encodeURIComponent(instanceName)}`, { method: "DELETE" });
  }

  // ─── Envio ─────────────────────────────────────────────────────────────────

  async checkNumbers(numbers: string[], category?: string): Promise<Map<string, boolean> | null> {
    if (numbers.length === 0) return new Map();
    try {
      const instanceName = await requireInstanceName(category);
      const res = await evolutionCall(`/chat/whatsappNumbers/${encodeURIComponent(instanceName)}`, {
        method: "POST",
        body: JSON.stringify({ numbers }),
      });
      if (!res.ok || !Array.isArray(res.json)) return null;
      const result = new Map<string, boolean>();
      for (const row of res.json as Array<Record<string, unknown>>) {
        const number = typeof row.number === "string" ? row.number.replace(/\D/g, "") : "";
        if (number) result.set(number, row.exists === true);
      }
      return result;
    } catch (err) {
      logger.warn({ err }, "Falha ao checar números no WhatsApp — seguindo sem checagem");
      return null;
    }
  }

  async sendMessage(input: IOutreachSendInput): Promise<OutreachSendOutcome> {
    const outcome = await this.dispatchMessage(input);
    if (!input.presentation || !outcome.ok || !outcome.providerId) return outcome;
    if (input.noWait) {
      await this.sendSecondImage(input);
      return outcome;
    }

    // "Aceita" pela Evolution não é envio: só conta com confirmação do WhatsApp.
    const delivery = await this.confirmSend(outcome.providerId, input.instanceName ?? (await requireInstanceName(input.category)));
    if (delivery === "CONFIRMED") {
      await this.sendSecondImage(input);
      return outcome;
    }
    return delivery === "REJECTED"
      ? { ok: false, errorCode: "WHATSAPP_REJECTED", error: "O WhatsApp recusou a mensagem" }
      : { ok: false, errorCode: "SEM_CONFIRMACAO", providerId: outcome.providerId, error: "Sem confirmação do WhatsApp; confira no celular antes de reenviar" };
  }

  /** 2ª foto da primeira mensagem, em separado. Se falhar, não reenvia a primeira. */
  private async sendSecondImage(input: IOutreachSendInput): Promise<void> {
    try {
      const image = (await getOutreachSettings(input.category)).secondImage?.split(",")[1];
      if (!image) return;
      const instanceName = input.instanceName ?? (await requireInstanceName(input.category));
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const result = await sendWhatsAppMediaDetailed(input.phone, image, "", { instanceName }, "image/jpeg");
      if (result.ok) return;
      await recordAttempt({
        kind: "photo", category: input.category ?? "global", phone: input.phone,
        error: `2ª foto da primeira mensagem: ${withDetail(result.error ?? "falha ao enviar", result.detail)}`,
      });
      await recordPhotoFailure();
    } catch (err) {
      logger.warn({ err }, "Falha ao enviar a 2ª foto da primeira mensagem");
    }
  }

  /** Onde a mensagem está agora. Requer DATABASE_SAVE_MESSAGE_UPDATE=true na Evolution. */
  async getDeliveryStatus(providerId: string, category?: string): Promise<OutreachDelivery> {
    const instance = encodeURIComponent(await requireInstanceName(category));
    const res = await evolutionCall(
      `/chat/findStatusMessage/${instance}`,
      { method: "POST", body: JSON.stringify({ where: { id: providerId } }) },
      5_000
    );
    if (!res.ok || !Array.isArray(res.json)) return "PENDING";
    const found = new Set((res.json as Array<{ status?: string }>).map((row) => row.status));
    if (found.has("READ") || found.has("PLAYED")) return "READ";
    if (found.has("DELIVERY_ACK")) return "DELIVERED";
    if (found.has("ERROR")) return "ERROR";
    return found.has("SERVER_ACK") ? "SENT" : "PENDING";
  }

  async hasStoredMessage(providerId: string, category?: string): Promise<boolean | null> {
    const instance = encodeURIComponent(await requireInstanceName(category));
    const res = await evolutionCall(`/chat/findMessages/${instance}`, {
      method: "POST",
      body: JSON.stringify({ where: { key: { id: providerId } } }),
    });
    const records = messagePage(res.json)?.records;
    return res.ok && records ? records.length > 0 : null;
  }

  async findMessages(from: Date, to: Date, category?: string) {
    const instance = encodeURIComponent(await requireInstanceName(category));
    const records: unknown[] = [];
    for (let page = 1; page <= 20; page++) {
      const res = await evolutionCall(`/chat/findMessages/${instance}`, {
        method: "POST",
        body: JSON.stringify({
          where: { messageTimestamp: { gte: from.toISOString(), lte: to.toISOString() } },
          page,
          offset: 100,
        }),
      });
      const found = messagePage(res.json);
      if (!res.ok || !found) return null;
      records.push(...found.records);
      if (page >= (found.pages ?? 1)) return { records, truncated: false };
    }
    return { records, truncated: true };
  }

  /** Requer DATABASE_SAVE_MESSAGE_UPDATE=true na Evolution. */
  private async confirmSend(messageId: string, instanceName: string): Promise<"CONFIRMED" | "REJECTED" | "UNKNOWN"> {
    if (process.env.VITEST) return "CONFIRMED";
    const instance = encodeURIComponent(instanceName);
    for (let attempt = 0; attempt < 10; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      try {
        const res = await evolutionCall(
          `/chat/findStatusMessage/${instance}`,
          { method: "POST", body: JSON.stringify({ where: { id: messageId } }) },
          5_000
        );
        if (!res.ok || !Array.isArray(res.json)) continue;
        const statuses = (res.json as Array<{ status?: string }>).map((row) => row.status);
        if (statuses.includes("ERROR")) {
          logger.warn({ messageId, instanceName }, "Envio recusado pelo WhatsApp");
          return "REJECTED";
        }
        if (statuses.some((s) => ["SERVER_ACK", "DELIVERY_ACK", "READ", "PLAYED"].includes(s ?? ""))) {
          return "CONFIRMED";
        }
      } catch (err) {
        logger.warn({ err }, "Falha ao consultar status da mensagem");
      }
    }
    logger.warn({ messageId, instanceName }, "Envio não confirmado pelo WhatsApp");
    return "UNKNOWN";
  }

  private async dispatchMessage(input: IOutreachSendInput): Promise<OutreachSendOutcome> {
    const instanceName = input.instanceName ?? (await requireInstanceName(input.category));

    // Outro ramo sem foto própria sai só com texto: a arte padrão é da barbearia.
    const custom = input.presentation ? (await getOutreachSettings(input.category)).firstImage?.split(",")[1] : undefined;
    if (input.presentation && (custom || (input.category ?? "global") === "global")) {
      // Sem a imagem não envia: a divulgação sai sempre com ela.
      const image = custom ?? (await loadPresentationImage());
      if (image === null) {
        return { ok: false, errorCode: "MEDIA_SEND_FAILED", error: "Falha ao carregar imagem" };
      }
      const result = await sendWhatsAppMediaDetailed(
        input.phone,
        image,
        input.text,
        { instanceName },
        custom ? "image/jpeg" : "image/png"
      );
      if (result.ok && result.providerId) return { ok: true, providerId: result.providerId };
      if (!result.ok) {
        return {
          ok: false,
          errorCode: result.errorCode ?? "MEDIA_SEND_FAILED",
          error: withDetail(result.error ?? "Falha ao enviar imagem", result.detail),
        };
      }
      return {
        ok: false,
        errorCode: "EVOLUTION_UNCONFIRMED",
        error: "Evolution não confirmou o envio da mídia",
      };
    }

    const result = await sendWhatsAppMessageDetailed(input.phone, input.text, { instanceName });
    if (result.ok && result.providerId) return { ok: true, providerId: result.providerId };
    return {
      ok: false,
      errorCode: result.ok ? "EVOLUTION_UNCONFIRMED" : result.errorCode ?? "SEND_FAILED",
      error: result.ok ? "Evolution não confirmou o envio" : withDetail(result.error ?? "Falha ao enviar", result.detail),
    };
  }

  async sendExtraImages(phone: string, category?: string, via?: string): Promise<void> {
    const instanceName = via ?? (await requireInstanceName(category));
    for (const [index, image] of (await getOutreachSettings(category)).extraImages.entries()) {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const result = await sendWhatsAppMediaDetailed(phone, image.split(",")[1] ?? "", "", { instanceName }, "image/jpeg");
      if (!result.ok) {
        await recordAttempt({
          kind: "photo", category: category ?? "global", phone,
          error: `Foto ${index + 1}: ${withDetail(result.error ?? "falha ao enviar", result.detail)}`,
        });
        await recordPhotoFailure();
      }
    }
  }

  async claimFollowUp(leadId: string): Promise<boolean> {
    try {
      const ok = await getRedisConnection().set(followUpKey(leadId), "1", "EX", 90 * 86_400, "NX");
      return Boolean(ok);
    } catch (err) {
      // Sem como garantir o envio único, não manda.
      logger.warn({ err }, "Redis indisponível — imagens não enviadas");
      return false;
    }
  }

  async releaseFollowUp(leadId: string): Promise<void> {
    await getRedisConnection().del(followUpKey(leadId)).catch(() => undefined);
  }

  async isOutboundPaused(): Promise<boolean> {
    const settings = await getPlatformWhatsAppSettings();
    return settings.outboundPaused === true;
  }

  // ─── Espaçamento global entre envios (vale entre campanhas) ───────────────

  async acquireSendSlot(minDelayMs: number, category?: string): Promise<number> {
    if (process.env.VITEST) return 0;
    try {
      const redis = getRedisConnection();
      const key = await slotKey(category);
      const ok = await redis.set(key, "1", "PX", minDelayMs, "NX");
      if (ok) return 0;
      const ttl = await redis.pttl(key);
      return ttl > 0 ? ttl : 1_000;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível no espaçamento de envios — segurando");
      return 60_000;
    }
  }

  async releaseSendSlot(category?: string): Promise<void> {
    if (process.env.VITEST) return;
    try {
      await getRedisConnection().del(await slotKey(category));
    } catch {
      // o slot expira sozinho
    }
  }
}
