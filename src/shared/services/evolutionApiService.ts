/**
 * Envio e pairing de WhatsApp via Evolution API (self-hosted).
 * @see https://doc.evolution-api.com/v2/api-reference/message-controller/send-text
 *
 * Env:
 *   EVOLUTION_API_URL         — base URL (ex.: https://evolution-api-s6ym.onrender.com)
 *   EVOLUTION_API_KEY         — API key global (header apikey)
 *   EVOLUTION_INSTANCE_NAME   — só mensagens da plataforma (contato / indicação)
 *
 * Envios de tenant exigem instanceName da barbearia (sem fallback global).
 */

import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { evolutionNotConfiguredError } from "@/modules/barbershops/utils/shopEvolutionInstance";
import { getApiRedisConnection } from "@/shared/infra/queue/redisConnection";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { recordPlatformSend } from "@/shared/services/humanPause";

const logger = getModuleLogger("evolution");

export function normalizeWhatsAppPhone(phone: string): string {
  const clean = phone.replace(/\D/g, "");
  if (!clean) return "";
  if (clean.length <= 11) return `55${clean}`;
  return clean;
}

function evolutionBaseUrl(): string | undefined {
  return process.env.EVOLUTION_API_URL?.trim()?.replace(/\/+$/, "") || undefined;
}

function evolutionApiKey(): string | undefined {
  return process.env.EVOLUTION_API_KEY?.trim() || undefined;
}

/** Servidor Evolution acessível (URL + chave). Instância por salão é outro passo. */
export function isEvolutionServerConfigured(): boolean {
  return Boolean(evolutionBaseUrl() && evolutionApiKey());
}

function isEvolutionConfigured(): boolean {
  return isEvolutionServerConfigured();
}

function requireEvolutionServer(): { baseUrl: string; apiKey: string } {
  const baseUrl = evolutionBaseUrl();
  const apiKey = evolutionApiKey();
  if (!baseUrl || !apiKey) throw evolutionNotConfiguredError();
  return { baseUrl, apiKey };
}

export type WhatsAppLogger = {
  info: (obj: object, msg?: string) => void;
  warn: (obj: object, msg?: string) => void;
};

export interface SendWhatsAppOptions {
  /**
   * Instância Evolution do salão. Obrigatória em envios de tenant.
   * Com `platform: true`, se vazia cai em `EVOLUTION_INSTANCE_NAME`.
   */
  instanceName?: string | null;
  /**
   * Mensagem da plataforma (contato, indicação). Pode usar a instância global da env.
   */
  platform?: boolean;
  log?: WhatsAppLogger;
}

export interface WhatsAppSendResult {
  ok: boolean;
  providerId?: string;
  providerStatus?: string;
  httpStatus?: number;
  errorCode?: string;
  error?: string;
  /** Motivo devolvido pela Evolution, sem telefone. */
  detail?: string;
}

async function rejectionDetail(res: Response): Promise<string | undefined> {
  try {
    const text = await res.text();
    let reason: unknown = text;
    try {
      const body = JSON.parse(text) as { response?: { message?: unknown }; message?: unknown; error?: unknown };
      reason = body.response?.message ?? body.message ?? body.error ?? text;
    } catch {
      // corpo que não é JSON vai como texto
    }
    const value = typeof reason === "string" ? reason : JSON.stringify(reason);
    return value.replace(/\d{8,}/g, (n) => `•••${n.slice(-4)}`).slice(0, 300) || undefined;
  } catch {
    return undefined;
  }
}

function resolveInstanceName(opts: SendWhatsAppOptions): string | undefined {
  const explicit = opts.instanceName?.trim() || undefined;
  if (opts.platform) {
    return explicit || process.env.EVOLUTION_INSTANCE_NAME?.trim() || undefined;
  }
  return explicit;
}

function extractMessageId(payload: unknown): string | undefined {
  const root = asRecord(payload);
  const key = asRecord(root?.key) ?? asRecord(asRecord(root?.data)?.key) ?? asRecord(asRecord(root?.message)?.key);
  const candidate = key?.id ?? root?.id ?? root?.messageId;
  return typeof candidate === "string" && candidate.trim()
    ? candidate.trim().slice(0, 160)
    : undefined;
}

export async function sendWhatsAppMessageDetailed(
  phone: string,
  message: string,
  options: string | SendWhatsAppOptions | undefined = undefined
): Promise<WhatsAppSendResult> {
  const opts: SendWhatsAppOptions =
    typeof options === "string" || options === null || options === undefined
      ? options === null || options === undefined
        ? {}
        : { instanceName: options }
      : options;

  const log = opts.log;
  const finalPhone = normalizeWhatsAppPhone(phone);
  if (!finalPhone || !message.trim()) {
    log?.warn({}, "WhatsApp: telefone ou mensagem inválidos");
    return { ok: false, errorCode: "INVALID_DESTINATION", error: "Telefone ou mensagem inválidos" };
  }

  const baseUrl = evolutionBaseUrl();
  const apiKey = evolutionApiKey();
  const instanceName = resolveInstanceName(opts);

  if (!baseUrl || !apiKey || !instanceName) {
    log?.warn(
      { platform: Boolean(opts.platform) },
      "WhatsApp não enviado: Evolution sem URL/chave ou sem instância do salão"
    );
    return { ok: false, errorCode: "CHANNEL_NOT_CONFIGURED", error: "Evolution ou instância não configurada" };
  }

  try {
    const platformSettings = await getPlatformWhatsAppSettings();
    if (platformSettings.outboundPaused) {
      log?.warn({}, "WhatsApp: envio pausado globalmente");
      return { ok: false, errorCode: "OUTBOUND_PAUSED", error: "Envios de WhatsApp pausados globalmente" };
    }
  } catch {
    // falha segura: não enviar
    return { ok: false, errorCode: "OUTBOUND_PAUSED", error: "Envios de WhatsApp pausados (falha de config)" };
  }

  const dailyLimit = Number(process.env.WHATSAPP_DAILY_LIMIT_PER_INSTANCE || 200);
  if (!process.env.VITEST) {
    try {
      const redis = getApiRedisConnection();
      const day = new Date().toISOString().slice(0, 10);
      const quotaKey = `wa:quota:${instanceName}:${day}`;
      const used = await redis.incr(quotaKey);
      if (used === 1) await redis.expire(quotaKey, 86_400);
      if (used > dailyLimit) {
        log?.warn({ instanceName, used, dailyLimit }, "WhatsApp: cota diária da instância esgotada");
        return { ok: false, errorCode: "QUOTA_EXCEEDED", error: "Cota diária de WhatsApp desta loja esgotada" };
      }
    } catch (err) {
      log?.warn({ err }, "WhatsApp: falha ao checar cota; envio segue");
    }
  }

  const url = `${baseUrl}/message/sendText/${encodeURIComponent(instanceName)}`;

  await recordPlatformSend(instanceName, finalPhone, message);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: apiKey,
      },
      body: JSON.stringify({ number: finalPhone, text: message }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      log?.warn(
        { status: res.status },
        "Falha ao enviar WhatsApp via Evolution API"
      );
      return {
        ok: false,
        httpStatus: res.status,
        errorCode: `EVOLUTION_HTTP_${res.status}`,
        error: "Evolution API rejeitou a mensagem", detail: await rejectionDetail(res),
      };
    }

    const body = typeof res.json === "function"
      ? await res.json().catch(() => null)
      : typeof res.text === "function"
        ? await res.text().catch(() => null)
        : null;
    log?.info({}, "WhatsApp aceito pela Evolution API");
    return {
      ok: true,
      providerId: extractMessageId(body),
      providerStatus: "accepted",
      httpStatus: res.status,
    };
  } catch (err) {
    log?.warn({ err }, "Erro ao enviar WhatsApp via Evolution API");
    return { ok: false, errorCode: "EVOLUTION_UNAVAILABLE", error: "Evolution API indisponível" };
  }
}

export async function sendWhatsAppMessage(
  phone: string,
  message: string,
  options: string | SendWhatsAppOptions | undefined = undefined,
): Promise<boolean> {
  return (await sendWhatsAppMessageDetailed(phone, message, options)).ok;
}

export async function sendWhatsAppMedia(
  phone: string,
  imageBase64: string,
  caption: string,
  options: string | SendWhatsAppOptions | undefined = undefined,
  mimeType = "image/png",
): Promise<boolean> {
  return (await sendWhatsAppMediaDetailed(phone, imageBase64, caption, options, mimeType)).ok;
}

export async function sendWhatsAppMediaDetailed(
  phone: string,
  imageBase64: string,
  caption: string,
  options: string | SendWhatsAppOptions | undefined = undefined,
  mimeType = "image/png",
): Promise<WhatsAppSendResult> {
  const opts: SendWhatsAppOptions =
    typeof options === "string" || options === null || options === undefined
      ? options === null || options === undefined
        ? {}
        : { instanceName: options }
      : options;

  const log = opts.log;
  const finalPhone = normalizeWhatsAppPhone(phone);
  if (!finalPhone || !imageBase64.trim()) {
    log?.warn({ phone }, "WhatsApp media: telefone ou imagem inválidos");
    return { ok: false, errorCode: "INVALID_DESTINATION", error: "Telefone ou imagem inválidos" };
  }

  const baseUrl = evolutionBaseUrl();
  const apiKey = evolutionApiKey();
  const instanceName = resolveInstanceName(opts);

  if (!baseUrl || !apiKey || !instanceName) {
    log?.warn(
      { phone: finalPhone },
      "Mídia WhatsApp não enviada: sem URL/chave ou sem instância do salão"
    );
    return { ok: false, errorCode: "CHANNEL_NOT_CONFIGURED", error: "Evolution ou instância não configurada" };
  }

  try {
    const platformSettings = await getPlatformWhatsAppSettings();
    if (platformSettings.outboundPaused) return { ok: false, errorCode: "OUTBOUND_PAUSED", error: "Envios de WhatsApp pausados globalmente" };
  } catch {
    return { ok: false, errorCode: "OUTBOUND_PAUSED", error: "Envios de WhatsApp pausados (falha de config)" };
  }

  const url = `${baseUrl}/message/sendMedia/${encodeURIComponent(instanceName)}`;

  await recordPlatformSend(instanceName, finalPhone, caption);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: apiKey,
      },
      body: JSON.stringify({
        number: finalPhone,
        mediatype: "image",
        mimetype: mimeType,
        media: imageBase64,
        caption,
      }),
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      log?.warn(
        { status: res.status },
        "Falha ao enviar mídia via Evolution API"
      );
      return { ok: false, httpStatus: res.status, errorCode: `EVOLUTION_HTTP_${res.status}`, error: "Evolution API rejeitou a mídia", detail: await rejectionDetail(res) };
    }

    const body = typeof res.json === "function" ? await res.json().catch(() => null) : null;
    const providerId = extractMessageId(body);
    if (!providerId) {
      log?.warn({ status: res.status }, "Evolution respondeu sem confirmar o ID da mídia");
      return { ok: false, httpStatus: res.status, errorCode: "EVOLUTION_UNCONFIRMED", error: "Evolution não confirmou o envio da mídia" };
    }
    log?.info({ providerId }, "Mídia aceita pela Evolution API");
    return { ok: true, providerId, providerStatus: "accepted", httpStatus: res.status };
  } catch (err) {
    log?.warn({ err }, "Erro ao enviar mídia via Evolution API");
    return { ok: false, errorCode: "EVOLUTION_UNAVAILABLE", error: "Evolution API indisponível" };
  }
}

export interface WhatsAppDocumentPayload {
  /** Conteúdo do arquivo em base64 (sem prefixo `data:`). */
  base64: string;
  fileName: string;
  mimeType?: string;
}

/**
 * Envia um documento (ex.: PDF da nota fiscal) no contrato oficial da Evolution API
 * v2 (OpenAPI 2.3.7): `POST /message/sendMedia/{instance}` em **multipart/form-data**
 * com `number`, `mediatype=document`, `media` (binário), `caption` e `fileName`.
 *
 * Nunca registra telefone, chave da API ou URL nos logs.
 */
export async function sendWhatsAppDocumentDetailed(
  phone: string,
  document: WhatsAppDocumentPayload,
  caption: string,
  options: string | SendWhatsAppOptions | undefined = undefined
): Promise<WhatsAppSendResult> {
  const opts: SendWhatsAppOptions =
    typeof options === "string" || options === null || options === undefined
      ? options === null || options === undefined
        ? {}
        : { instanceName: options }
      : options;

  const log = opts.log;
  const finalPhone = normalizeWhatsAppPhone(phone);
  if (!finalPhone || !document.base64.trim() || !document.fileName.trim()) {
    log?.warn({}, "WhatsApp document: telefone ou arquivo inválidos");
    return { ok: false, errorCode: "INVALID_DESTINATION", error: "Telefone ou arquivo inválidos" };
  }

  const baseUrl = evolutionBaseUrl();
  const apiKey = evolutionApiKey();
  const instanceName = resolveInstanceName(opts);

  if (!baseUrl || !apiKey || !instanceName) {
    log?.warn({}, "Documento não enviado: Evolution sem URL/chave ou sem instância do salão");
    return {
      ok: false,
      errorCode: "CHANNEL_NOT_CONFIGURED",
      error: "Evolution ou instância não configurada",
    };
  }

  try {
    const platformSettings = await getPlatformWhatsAppSettings();
    if (platformSettings.outboundPaused) {
      log?.warn({}, "WhatsApp: envio pausado globalmente");
      return { ok: false, errorCode: "OUTBOUND_PAUSED", error: "Envios de WhatsApp pausados globalmente" };
    }
  } catch {
    // falha segura: não enviar
    return { ok: false, errorCode: "OUTBOUND_PAUSED", error: "Envios de WhatsApp pausados (falha de config)" };
  }

  const url = `${baseUrl}/message/sendMedia/${encodeURIComponent(instanceName)}`;
  const form = new FormData();
  form.append("number", finalPhone);
  form.append("mediatype", "document");
  form.append(
    "media",
    new Blob([Buffer.from(document.base64, "base64")], {
      type: document.mimeType ?? "application/pdf",
    }),
    document.fileName
  );
  if (caption.trim()) form.append("caption", caption);
  form.append("fileName", document.fileName);

  await recordPlatformSend(instanceName, finalPhone, caption.trim() ? caption : document.fileName);

  try {
    // Sem Content-Type manual: o fetch monta o boundary do multipart.
    const res = await fetch(url, {
      method: "POST",
      headers: {
        apikey: apiKey,
      },
      body: form,
    });

    if (!res.ok) {
      log?.warn({ status: res.status }, "Falha ao enviar documento via Evolution API");
      return {
        ok: false,
        httpStatus: res.status,
        errorCode: `EVOLUTION_HTTP_${res.status}`,
        error: "Evolution API rejeitou o documento",
      };
    }

    const body = typeof res.json === "function" ? await res.json().catch(() => null) : null;
    log?.info({}, "Documento aceito pela Evolution API");
    return {
      ok: true,
      providerId: extractMessageId(body),
      providerStatus: "accepted",
      httpStatus: res.status,
    };
  } catch (err) {
    log?.warn({ err }, "Erro ao enviar documento via Evolution API");
    return { ok: false, errorCode: "EVOLUTION_UNAVAILABLE", error: "Evolution API indisponível" };
  }
}

export function isWhatsAppGatewayConfigured(): boolean {
  return isEvolutionConfigured();
}

export type EvolutionConnectionState = "open" | "connecting" | "close";

async function evolutionRequest(
  path: string,
  init: RequestInit = {}
): Promise<{ ok: boolean; status: number; json: unknown }> {
  const { baseUrl, apiKey } = requireEvolutionServer();
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      apikey: apiKey,
      ...(init.headers as Record<string, string> | undefined),
    },
    signal: init.signal ?? AbortSignal.timeout(10_000),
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function extractQrBase64(payload: unknown): string | null {
  const root = asRecord(payload);
  if (!root) return null;
  const qr = asRecord(root.qrcode);
  const candidates = [qr?.base64, root.base64, qr?.code, root.code];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) {
      const v = c.trim();
      return v.startsWith("data:") ? v : `data:image/png;base64,${v}`;
    }
  }
  return null;
}

export function extractPairingCode(payload: unknown): string | null {
  const roots: Array<Record<string, unknown>> = [];
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const record = asRecord(item);
      if (record) roots.push(record);
    }
  } else {
    const root = asRecord(payload);
    if (root) roots.push(root);
  }

  for (const root of roots) {
    const nested = asRecord(root.qrcode);
    const candidates = [
      root.pairingCode,
      root.pairing_code,
      nested?.pairingCode,
      nested?.pairing_code,
    ];
    for (const candidate of candidates) {
      if (typeof candidate !== "string") continue;
      // Ex.: "ABCD-EFGH" ou "WZYEH1YY" — nunca o token Baileys "2@..."
      const normalized = candidate.trim().replace(/\s+/g, "");
      if (/^[A-Za-z0-9-]{6,16}$/.test(normalized) && !normalized.includes("@")) {
        return normalized.toUpperCase();
      }
    }
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Pairing code exige instância em `close`. Logout sozinho deixa a Evolution
 * em loop de ChannelStartup (como nos logs LOGOUT/REMOVED). Por isso:
 * delete → create (sem QR) → connect?number= → poll do pairingCode.
 */
export async function startEvolutionPairingCode(
  instanceName: string,
  phoneNumber: string
): Promise<string | null> {
  await deleteEvolutionInstance(instanceName).catch(() => undefined);
  await sleep(1_500);

  await createEvolutionInstance(instanceName, {
    qrcode: false,
    number: phoneNumber,
  });
  await sleep(2_000);

  // Espera estabilizar em close (create sem qrcode não deve ir para connecting)
  for (let i = 0; i < 6; i++) {
    const state = await fetchEvolutionConnectionState(instanceName);
    if (state === "open") return null;
    if (state === "close") break;
    if (state === "connecting") {
      // Sessão antiga ainda presa: wipe e recria uma vez
      await deleteEvolutionInstance(instanceName).catch(() => undefined);
      await sleep(1_500);
      await createEvolutionInstance(instanceName, {
        qrcode: false,
        number: phoneNumber,
      });
      await sleep(2_000);
      break;
    }
    await sleep(1_000);
  }

  const path = `/instance/connect/${encodeURIComponent(instanceName)}?number=${encodeURIComponent(phoneNumber)}`;

  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await evolutionRequest(path, {
      signal: AbortSignal.timeout(25_000),
    });
    if (res.ok) {
      const code = extractPairingCode(res.json);
      if (code) return code;
    }
    await sleep(2_000);
  }

  return null;
}

/** @deprecated Prefer startEvolutionPairingCode — mantido para testes legados. */
export async function fetchEvolutionPairingCode(
  instanceName: string,
  phoneNumber: string
): Promise<string | null> {
  return startEvolutionPairingCode(instanceName, phoneNumber);
}

export function extractConnectionState(payload: unknown): EvolutionConnectionState {
  const root = asRecord(payload);
  const instance = asRecord(root?.instance);
  const raw = String(instance?.state ?? root?.state ?? "close").toLowerCase();
  if (raw === "open") return "open";
  if (raw === "connecting") return "connecting";
  return "close";
}

export async function createEvolutionInstance(
  instanceName: string,
  options?: { qrcode?: boolean; number?: string }
): Promise<unknown> {
  const body: Record<string, unknown> = {
    instanceName,
    qrcode: options?.qrcode ?? true,
    integration: "WHATSAPP-BAILEYS",
  };
  if (options?.number) body.number = options.number;

  const res = await evolutionRequest("/instance/create", {
    method: "POST",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  if (res.ok || res.status === 403 || res.status === 409) return res.json;
  throw new AppError("Não foi possível criar a sessão de WhatsApp. Tente de novo.", 502);
}

export async function fetchEvolutionQr(instanceName: string): Promise<string | null> {
  const res = await evolutionRequest(`/instance/connect/${encodeURIComponent(instanceName)}`);
  if (!res.ok) return null;
  return extractQrBase64(res.json);
}

export async function fetchEvolutionConnectionState(
  instanceName: string
): Promise<EvolutionConnectionState> {
  const res = await evolutionRequest(
    `/instance/connectionState/${encodeURIComponent(instanceName)}`
  );
  if (!res.ok) return "close";
  return extractConnectionState(res.json);
}

/**
 * Igual a `fetchEvolutionConnectionState`, mas falha (lança) quando a Evolution
 * não responde com 2xx — usado pelo painel master para diferenciar
 * "instância fechada" de "Evolution inacessível".
 */
export async function fetchEvolutionConnectionStateStrict(
  instanceName: string
): Promise<EvolutionConnectionState> {
  const res = await evolutionRequest(
    `/instance/connectionState/${encodeURIComponent(instanceName)}`
  );
  if (!res.ok) {
    throw new Error(`Evolution respondeu ${res.status}`);
  }
  const root = asRecord(res.json);
  const instance = asRecord(root?.instance);
  const state = String(instance?.state ?? root?.state ?? "").trim().toLowerCase();
  if (state === "open" || state === "connecting" || state === "close") return state;
  throw new Error("Evolution retornou um estado de conexão desconhecido");
}

export async function logoutEvolutionInstance(instanceName: string): Promise<void> {
  await evolutionRequest(`/instance/logout/${encodeURIComponent(instanceName)}`, {
    method: "DELETE",
  });
}

export async function deleteEvolutionInstance(instanceName: string): Promise<void> {
  await evolutionRequest(`/instance/delete/${encodeURIComponent(instanceName)}`, {
    method: "DELETE",
  });
}


/** Resultado do download de mídia inbound da Evolution. */
export interface EvolutionMediaDownload {
  buffer: Buffer;
  mimetype: string;
  fileName?: string;
}

const EVOLUTION_MEDIA_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Mimetypes aceitos na mídia recebida pelo WhatsApp.
 *
 * Isto é **filtro de entrada**, não decisão de formato: o formato real do
 * arquivo é decidido depois pelo **conteúdo** (magic bytes, em
 * `detectImportFormat`). O mimetype só evita baixar o que o assistente não
 * sabe ler de cara (áudio, vídeo, executável).
 *
 * Precisa cobrir todos os formatos que a importação aceita: `.xlsx`, `.xlsm`,
 * `.xls`, `.ods`, PDF e texto delimitado.
 */
const EVOLUTION_MEDIA_ALLOWED_MIMES = new Set([
  // .xlsx
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  // .xlsm (macro habilitada) — a macro nunca é executada pelo importador.
  "application/vnd.ms-excel.sheet.macroEnabled.12",
  // .xls (Excel 97-2003)
  "application/vnd.ms-excel",
  "application/excel",
  "application/x-msexcel",
  // .ods (OpenDocument Spreadsheet)
  "application/vnd.oasis.opendocument.spreadsheet",
  // texto delimitado
  "text/csv",
  "application/csv",
  "text/plain",
  "text/tab-separated-values",
  // imagens
  "image/png",
  "image/jpeg",
  "image/webp",
  // PDF
  "application/pdf",
]);

/**
 * Baixa uma mídia recebida no webhook (imagem/documento) da Evolution.
 * Best-effort: retorna null em qualquer falha ou tipo não permitido.
 */

/** Endereços de metadados da nuvem — nunca podem ser alvo de download. */
const METADATA_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata"]);

function isAllowedMediaUrl(raw: string): { ok: boolean; reason?: string } {
  let base: URL;
  let target: URL;
  try {
    const b = process.env.EVOLUTION_API_URL?.trim()?.replace(/\/+$/, "") || "";
    base = new URL(b);
    target = new URL(raw);
  } catch {
    return { ok: false, reason: "url-invalida" };
  }
  if (target.protocol !== base.protocol && target.protocol !== "https:") {
    return { ok: false, reason: "esquema-nao-permitido" };
  }
  if (METADATA_HOSTS.has(target.hostname.toLowerCase())) {
    return { ok: false, reason: "ip-de-metadados" };
  }
  // Só volta para o mesmo host (e porta) da Evolution API — assim uma URL
  // Fornecida pela Evolution não vira um proxy para a rede interna.
  if (target.hostname !== base.hostname || target.port !== base.port) {
    return { ok: false, reason: "host-ou-porta-diferente" };
  }
  return { ok: true };
}

export async function downloadEvolutionMedia(
  instanceName: string | null | undefined,
  messageId: string,
  remoteJid?: string,
  allowedMimes: ReadonlySet<string> = EVOLUTION_MEDIA_ALLOWED_MIMES,
): Promise<EvolutionMediaDownload | null> {
  const baseUrl = evolutionBaseUrl();
  const apiKey = evolutionApiKey();
  const instance = instanceName?.trim();
  if (!baseUrl || !apiKey || !instance || !messageId) return null;

  const key: Record<string, unknown> = { id: messageId };
  if (remoteJid) key.remoteJid = remoteJid;

  const candidates = [
    `${baseUrl}/chat/getBase64FromMediaMessage/${encodeURIComponent(instance)}`,
  ];

  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: apiKey },
        body: JSON.stringify({ message: { key } }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as Record<string, unknown>;
      const base64 =
        (typeof json.base64 === "string" && json.base64) ||
        (typeof json.media === "string" && json.media) ||
        (typeof (json.data as Record<string, unknown> | undefined)?.base64 === "string"
          ? (json.data as Record<string, unknown>).base64
          : undefined);
      const mimetype =
        (typeof json.mimetype === "string" && json.mimetype) ||
        (typeof json.mimeType === "string" && json.mimeType) ||
        (typeof (json.data as Record<string, unknown> | undefined)?.mimetype === "string"
          ? (json.data as Record<string, unknown>).mimetype
          : undefined) ||
        "application/octet-stream";
      const fileName =
        (typeof json.fileName === "string" && json.fileName) ||
        (typeof json.filename === "string" && json.filename) ||
        undefined;

      if (typeof base64 === "string" && base64.trim()) {
        const clean = base64.replace(/^data:[^;]+;base64,/, "");
        if (clean.length > Math.ceil((EVOLUTION_MEDIA_MAX_BYTES * 4) / 3) + 100) continue;
        const buffer = Buffer.from(clean, "base64");
        if (buffer.length === 0 || buffer.length > EVOLUTION_MEDIA_MAX_BYTES) continue;
        if (!allowedMimes.has(mimetype as string)) continue;
        return { buffer, mimetype: mimetype as string, fileName };
      }

      const mediaUrl =
        (typeof json.mediaUrl === "string" && json.mediaUrl) ||
        (typeof json.url === "string" && json.url) ||
        (typeof (json.data as Record<string, unknown> | undefined)?.url === "string"
          ? (json.data as Record<string, unknown>).url
          : undefined);
      if (typeof mediaUrl === "string" && mediaUrl.trim()) {
        const check = isAllowedMediaUrl(mediaUrl);
        if (!check.ok) {
          logger.warn({ reason: check.reason }, "downloadEvolutionMedia: URL bloqueada");
          continue;
        }
        const r = await fetch(mediaUrl, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
        if (r.status >= 300 && r.status < 400) {
          logger.warn({ status: r.status }, "downloadEvolutionMedia: redirect bloqueado");
          continue;
        }
        if (!r.ok) continue;

        // Content-Length: recusa antes de ler o corpo quando já dá para saber
        // que o arquivo passa do limite.
        const declaredLength = Number(r.headers.get("content-length") ?? "");
        if (Number.isFinite(declaredLength) && declaredLength > EVOLUTION_MEDIA_MAX_BYTES) {
          logger.warn({ declaredLength }, "downloadEvolutionMedia: arquivo grande demais (content-length)");
          await r.body?.cancel().catch(() => undefined);
          continue;
        }

        const reader = r.body?.getReader();
        if (!reader) continue;
        const chunks: Uint8Array[] = [];
        let total = 0;
        let tooBig = false;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > EVOLUTION_MEDIA_MAX_BYTES) {
              tooBig = true;
              // Cancela o reader: a conexão não fica aberta consumindo banda.
              await reader.cancel().catch(() => undefined);
              break;
            }
            chunks.push(value);
          }
        }
        if (tooBig) {
          logger.warn({ total }, "downloadEvolutionMedia: corpo maior que o limite");
          continue;
        }
        const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
        if (buf.length === 0 || buf.length > EVOLUTION_MEDIA_MAX_BYTES) continue;
        const mt = r.headers.get("content-type")?.split(";")[0]?.trim() || (mimetype as string);
        if (!allowedMimes.has(mt)) continue;
        return { buffer: buf, mimetype: mt, fileName };
      }
    } catch {
      // tenta próximo candidato
    }
  }
  return null;
}
