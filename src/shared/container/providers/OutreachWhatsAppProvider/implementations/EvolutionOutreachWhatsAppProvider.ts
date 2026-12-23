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
  extractConnectionState,
  extractPairingCode,
  extractQrBase64,
  isEvolutionServerConfigured,
  sendWhatsAppMedia,
  sendWhatsAppMessageDetailed,
} from "@/shared/services/evolutionApiService";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { loadSecureExternalImage } from "@/shared/services/secureImageLoader";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { getOutreachConfig } from "@/modules/outreach/services/outreachConfig";
import type {
  IOutreachInstanceStatus,
  IProvisionOutreachInstanceResult,
} from "@/modules/outreach/dtos/IOutreachDTO";
import type {
  IOutreachSendInput,
  IOutreachWhatsAppProvider,
  OutreachSendOutcome,
} from "../IOutreachWhatsAppProvider";

const logger = getModuleLogger("outreach:provider");
const SEND_SLOT_KEY = "outreach:send-slot";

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

function requireInstanceName(): string {
  const name = getOutreachConfig().instanceName;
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
    events: ["MESSAGES_UPSERT"],
  };
}

async function evolutionCall(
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

const PRESENTATION_FILES = ["1.jpg", "2.jpg", "3.jpg", "4.jpg"];

const followUpKey = (leadId: string) => `outreach:follow-up:${leadId}`;

export async function loadPresentationImages(): Promise<string[]> {
  try {
    return await Promise.all(
      PRESENTATION_FILES.map((file) =>
        readFile(path.join(process.cwd(), "assets", "divulgacao", file), "base64")
      )
    );
  } catch (err) {
    logger.warn({ err }, "Imagens de apresentação não encontradas");
    return [];
  }
}

export class EvolutionOutreachWhatsAppProvider implements IOutreachWhatsAppProvider {
  // ─── Instância ─────────────────────────────────────────────────────────────

  async getInstanceStatus(): Promise<IOutreachInstanceStatus> {
    const instanceName = getOutreachConfig().instanceName;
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
      return { configured: true, instanceName, state: extractConnectionState(res.json), webhookUrl: url };
    } catch (err) {
      logger.warn({ err }, "Evolution inacessível ao consultar instância de divulgação");
      return { configured: true, instanceName, state: "unreachable", webhookUrl: url };
    }
  }

  async provisionInstance(
    opts: { phoneNumber?: string } = {}
  ): Promise<IProvisionOutreachInstanceResult> {
    const instanceName = requireInstanceName();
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

    const created = await evolutionCall(
      "/instance/create",
      { method: "POST", body: JSON.stringify(createBody) },
      25_000
    );
    // 403/409: a instância já existe — segue para reconectar e registrar o webhook.
    if (!created.ok && created.status !== 403 && created.status !== 409) {
      throw new AppError("Não foi possível criar a instância de divulgação", 502);
    }

    const webhookRegistered = await this.applyWebhook(instanceName);

    const status = await this.getInstanceStatus();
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

  async fetchQr(): Promise<string | null> {
    const instanceName = requireInstanceName();
    const res = await evolutionCall(`/instance/connect/${encodeURIComponent(instanceName)}`, {}, 25_000);
    return res.ok ? extractQrBase64(res.json) : null;
  }

  async logout(): Promise<void> {
    const instanceName = requireInstanceName();
    await evolutionCall(`/instance/logout/${encodeURIComponent(instanceName)}`, { method: "DELETE" });
  }

  // ─── Envio ─────────────────────────────────────────────────────────────────

  async checkNumbers(numbers: string[]): Promise<Map<string, boolean> | null> {
    if (numbers.length === 0) return new Map();
    try {
      const instanceName = requireInstanceName();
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
    const instanceName = requireInstanceName();

    if (input.imageUrl) {
      const image = await this.loadImage(input.imageUrl);
      if (image) {
        const ok = await sendWhatsAppMedia(input.phone, image.base64, input.text, { instanceName }, image.mimeType);
        return ok
          ? { ok: true, providerId: null }
          : { ok: false, errorCode: "MEDIA_SEND_FAILED", error: "Falha ao enviar imagem" };
      }
    }

    if (!input.imageUrl && (input.presentation || input.followUp)) {
      const all = await loadPresentationImages();
      const images = input.followUp ? all.slice(1) : all.slice(0, 1);
      // Sem os arquivos no servidor, segue só o texto.
      if (images.length) {
        for (const [index, image] of images.entries()) {
          if (index > 0 && !process.env.VITEST) {
            await new Promise((resolve) => setTimeout(resolve, 2_000 + Math.random() * 2_000));
          }
          const caption = index === 0 ? input.text : "";
          const ok = await sendWhatsAppMedia(input.phone, image, caption, { instanceName }, "image/jpeg");
          // Com o texto já entregue, falha numa imagem extra não reenvia tudo.
          if (!ok && index === 0) {
            return { ok: false, errorCode: "MEDIA_SEND_FAILED", error: "Falha ao enviar imagem" };
          }
          if (!ok) logger.warn("Imagem de apresentação não enviada");
        }
        return { ok: true, providerId: null };
      }
    }

    const result = await sendWhatsAppMessageDetailed(input.phone, input.text, { instanceName });
    if (result.ok) return { ok: true, providerId: result.providerId ?? null };
    return {
      ok: false,
      errorCode: result.errorCode ?? "SEND_FAILED",
      error: result.error ?? "Falha ao enviar",
    };
  }

  private async loadImage(imageUrl: string): Promise<{ base64: string; mimeType: string } | null> {
    if (imageUrl.startsWith("data:image")) {
      const match = imageUrl.match(/^data:(image\/[\w.+-]+);base64,(.+)$/);
      return match ? { mimeType: match[1]!, base64: match[2]! } : null;
    }
    if (!/^https:\/\//.test(imageUrl)) return null;
    try {
      const { buffer, mimeType } = await loadSecureExternalImage(imageUrl, { timeoutMs: 10_000 });
      if (buffer.length === 0) return null;
      return { base64: buffer.toString("base64"), mimeType: mimeType ?? "image/jpeg" };
    } catch (err) {
      logger.warn({ err }, "Falha ao carregar imagem da campanha — enviando só o texto");
      return null;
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

  async acquireSendSlot(minDelayMs: number): Promise<number> {
    if (process.env.VITEST) return 0;
    try {
      const redis = getRedisConnection();
      const ok = await redis.set(SEND_SLOT_KEY, "1", "PX", minDelayMs, "NX");
      if (ok) return 0;
      const ttl = await redis.pttl(SEND_SLOT_KEY);
      return ttl > 0 ? ttl : 1_000;
    } catch (err) {
      logger.warn({ err }, "Redis indisponível no espaçamento de envios — seguindo");
      return 0;
    }
  }

  async releaseSendSlot(): Promise<void> {
    if (process.env.VITEST) return;
    try {
      await getRedisConnection().del(SEND_SLOT_KEY);
    } catch {
      // o slot expira sozinho
    }
  }
}
