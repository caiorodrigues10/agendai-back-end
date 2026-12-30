/**
 * Conexão do número da plataforma (assistente do dono) pelo painel de admin.
 */
import { AppError } from "@/shared/errors/AppError";
import { extractPairingCode, extractQrBase64 } from "@/shared/services/evolutionApiService";

async function call(path: string, method = "GET", body?: unknown) {
  const url = process.env.EVOLUTION_API_URL?.trim()?.replace(/\/+$/, "");
  const key = process.env.EVOLUTION_API_KEY?.trim();
  if (!url || !key) throw new AppError("Evolution API não configurada", 503);
  const res = await fetch(`${url}${path}`, {
    method,
    headers: { "Content-Type": "application/json", apikey: key },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(25_000),
  });
  return { ok: res.ok, status: res.status, json: (await res.json().catch(() => null)) as unknown };
}

function instanceName(): string {
  const name = process.env.EVOLUTION_INSTANCE_NAME?.trim();
  if (!name) throw new AppError("Defina EVOLUTION_INSTANCE_NAME no servidor", 503);
  return name;
}

/** Sem o webhook o número conecta, mas o assistente não recebe mensagens. */
async function applyWebhook(name: string): Promise<boolean> {
  const api = process.env.PUBLIC_API_URL?.trim()?.replace(/\/+$/, "").replace(/\/api$/, "");
  const secret = process.env.EVOLUTION_WEBHOOK_SECRET?.trim();
  if (!api || !secret) return false;
  const res = await call(`/webhook/set/${encodeURIComponent(name)}`, "POST", {
    webhook: {
      enabled: true,
      url: `${api}/api/webhooks/evolution/platform`,
      byEvents: false,
      base64: false,
      headers: { "x-webhook-secret": secret },
      events: ["MESSAGES_UPSERT", "CONNECTION_UPDATE"],
    },
  });
  return res.ok;
}

export async function connectPlatformNumber() {
  const name = instanceName();
  const created = await call("/instance/create", "POST", {
    instanceName: name,
    qrcode: true,
    integration: "WHATSAPP-BAILEYS",
    groupsIgnore: true,
  });
  // 403/409: a instância já existe.
  if (!created.ok && created.status !== 403 && created.status !== 409) {
    throw new AppError("Não foi possível criar a conexão do número", 502);
  }
  const webhookRegistered = await applyWebhook(name);
  const res = await call(`/instance/connect/${encodeURIComponent(name)}`);
  if (!res.ok) throw new AppError("Não foi possível gerar o QR Code", 502);
  return {
    qrBase64: extractQrBase64(res.json) ?? extractQrBase64(created.json),
    pairingCode: extractPairingCode(res.json),
    webhookRegistered,
  };
}

export async function disconnectPlatformNumber() {
  const res = await call(`/instance/logout/${encodeURIComponent(instanceName())}`, "DELETE");
  if (!res.ok) throw new AppError("Não foi possível desconectar o número", 502);
  return { loggedOut: true };
}
