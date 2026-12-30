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

const webhookUrl = () => {
  const api = process.env.PUBLIC_API_URL?.trim()?.replace(/\/+$/, "").replace(/\/api$/, "");
  return api ? `${api}/api/webhooks/evolution/platform` : null;
};

export async function getPlatformNumberStatus() {
  const name = process.env.EVOLUTION_INSTANCE_NAME?.trim() || null;
  const status = { instanceName: name, state: "unconfigured", phone: null as string | null, webhookOk: null as boolean | null };
  if (!name || !process.env.EVOLUTION_API_URL?.trim() || !process.env.EVOLUTION_API_KEY?.trim()) return status;
  const id = encodeURIComponent(name);
  try {
    const res = await call(`/instance/connectionState/${id}`);
    const body = res.json as { instance?: { state?: string }; state?: string } | null;
    // 404 = o número ainda não foi criado.
    status.state = res.ok ? (body?.instance?.state ?? body?.state ?? "unreachable") : res.status === 404 ? "close" : "unreachable";
    if (status.state !== "open") return status;

    const list = await call(`/instance/fetchInstances?instanceName=${id}`);
    const items = (Array.isArray(list.json) ? list.json : []) as Array<{
      name?: string; ownerJid?: string; instance?: { instanceName?: string; owner?: string };
    }>;
    const item = items.find((i) => (i.name ?? i.instance?.instanceName) === name);
    status.phone = (item?.ownerJid ?? item?.instance?.owner)?.split(/[@:]/)[0] ?? null;

    const hook = await call(`/webhook/find/${id}`);
    const found = hook.json as { enabled?: boolean; url?: string } | null;
    if (hook.ok) status.webhookOk = Boolean(found?.enabled && found.url === webhookUrl());
  } catch {
    if (status.state !== "open") status.state = "unreachable";
  }
  return status;
}

/** Sem o webhook o número conecta, mas o assistente não recebe mensagens. */
async function applyWebhook(name: string): Promise<boolean> {
  const url = webhookUrl();
  const secret = process.env.EVOLUTION_WEBHOOK_SECRET?.trim();
  if (!url || !secret) return false;
  const res = await call(`/webhook/set/${encodeURIComponent(name)}`, "POST", {
    webhook: {
      enabled: true,
      url,
      byEvents: false,
      base64: false,
      headers: { "x-webhook-secret": secret },
      events: ["MESSAGES_UPSERT", "CONNECTION_UPDATE"],
    },
  });
  return res.ok;
}

export async function connectPlatformNumber(phoneNumber?: string) {
  const name = instanceName();
  const number = phoneNumber?.replace(/\D/g, "") || undefined;
  if (number && (number.length < 12 || number.length > 13)) throw new AppError("Informe o número com DDD", 400);
  const current = await getPlatformNumberStatus();
  if (current.state === "unreachable") throw new AppError("Evolution indisponível. Tente novamente.", 503);
  if (current.state === "open") {
    return { qrBase64: null, pairingCode: null, webhookRegistered: await applyWebhook(name) };
  }
  const created = await call("/instance/create", "POST", {
    instanceName: name,
    qrcode: !number,
    ...(number ? { number } : {}),
    integration: "WHATSAPP-BAILEYS",
    groupsIgnore: true,
  });
  // 403/409: a instância já existe.
  if (!created.ok && created.status !== 403 && created.status !== 409) {
    throw new AppError("Não foi possível criar a conexão do número", 502);
  }
  const webhookRegistered = await applyWebhook(name);
  const res = await call(`/instance/connect/${encodeURIComponent(name)}${number ? `?number=${number}` : ""}`);
  if (!res.ok) throw new AppError("Não foi possível gerar o código de conexão", 502);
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
