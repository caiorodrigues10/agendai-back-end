import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("salon-bot:webhook");

/** Diz à Evolution para onde mandar as mensagens do número do salão. Nunca lança erro. */
export async function registerSalonWebhook(instanceName: string): Promise<boolean> {
  if (process.env.VITEST) return false;
  const api = process.env.EVOLUTION_API_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.EVOLUTION_API_KEY?.trim();
  const secret = process.env.EVOLUTION_WEBHOOK_SECRET?.trim();
  const publicApi = process.env.PUBLIC_API_URL?.trim().replace(/\/+$/, "").replace(/\/api$/, "");
  if (!api || !apiKey || !secret || !publicApi) {
    logger.warn({ instanceName }, "Webhook do salão não registrado: confira PUBLIC_API_URL e Evolution no .env");
    return false;
  }
  try {
    const res = await fetch(`${api}/webhook/set/${encodeURIComponent(instanceName)}`, {
      method: "POST",
      headers: { apikey: apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        webhook: {
          enabled: true,
          url: `${publicApi}/api/webhooks/evolution/ai`,
          headers: { "x-webhook-secret": secret },
          byEvents: false,
          base64: false,
          events: ["MESSAGES_UPSERT"],
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) logger.warn({ instanceName, status: res.status }, "Falha ao registrar webhook do salão");
    return res.ok;
  } catch (err) {
    logger.warn({ instanceName, err }, "Falha ao registrar webhook do salão");
    return false;
  }
}
