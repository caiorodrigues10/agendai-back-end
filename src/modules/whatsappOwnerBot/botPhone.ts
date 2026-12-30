import { instanceForShop } from "@/shared/services/platformNumbers";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("owner-bot");
const CACHE_MS = 60_000;

let cache: { key: string; phone: string | null; expiresAt: number } | null = null;

/** "5511999999999:12@s.whatsapp.net" → "5511999999999" */
function digitsFromJid(jid: unknown): string | null {
  if (typeof jid !== "string") return null;
  const digits = jid.split("@")[0].split(":")[0].replace(/\D/g, "");
  return digits.length >= 10 ? digits : null;
}

async function fetchConnectedPhone(
  baseUrl: string,
  apiKey: string,
  instance: string
): Promise<string | null> {
  try {
    const res = await fetch(
      `${baseUrl}/instance/fetchInstances?instanceName=${encodeURIComponent(instance)}`,
      { headers: { apikey: apiKey }, signal: AbortSignal.timeout(4000) }
    );
    if (!res.ok) return null;
    const body: any = await res.json();
    const list: any[] = Array.isArray(body) ? body : [body];
    // v2: { name, ownerJid } · v1: { instance: { instanceName, owner } }
    const found = list.find(
      (item) => (item?.name ?? item?.instance?.instanceName) === instance
    );
    return digitsFromJid(found?.ownerJid ?? found?.instance?.owner);
  } catch (err) {
    logger.warn({ err }, "Não foi possível ler o número do bot na Evolution");
    return null;
  }
}

/**
 * Número do bot da plataforma: o que está conectado na Evolution.
 * OWNER_BOT_PHONE vale só como reserva, se a Evolution não responder.
 */
export async function resolveOwnerBotPhone(barbershopId?: string): Promise<string | null> {
  const fallback = process.env.OWNER_BOT_PHONE?.trim().replace(/\D/g, "") || null;
  const baseUrl = process.env.EVOLUTION_API_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.EVOLUTION_API_KEY?.trim();
  let instance = process.env.EVOLUTION_INSTANCE_NAME?.trim();
  if (!baseUrl || !apiKey || !instance) return fallback;
  if (barbershopId) {
    const isOpen = async (name: string) => Boolean(await fetchConnectedPhone(baseUrl, apiKey, name));
    instance = (await instanceForShop(barbershopId, isOpen).catch(() => null)) ?? instance;
  }

  const key = `${baseUrl}|${instance}`;
  if (!cache || cache.key !== key || cache.expiresAt <= Date.now()) {
    const phone = await fetchConnectedPhone(baseUrl, apiKey, instance);
    cache = { key, phone, expiresAt: Date.now() + CACHE_MS };
  }
  return cache.phone ?? fallback;
}
