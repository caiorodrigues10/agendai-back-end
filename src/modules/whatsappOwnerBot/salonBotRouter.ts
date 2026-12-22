import { extractOwnerBotPhone } from "./commands/extractors";
import { enqueueOwnerBotMessage } from "@/shared/infra/queue/ownerBotQueue";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { parseEvolutionWebhook } from "@/shared/services/evolutionWebhook";
import { sanitizeOwnerBotText } from "./ownerBotPrivacy";
import { findSalonScope } from "./salonBot";

export async function routeToSalonBot(body: unknown): Promise<boolean> {
  const event = parseEvolutionWebhook(body);
  if (event.type === "IGNORED") return false;
  const scope = await findSalonScope(event.instanceName, event.phone).catch(() => null);
  if (!scope || !(await getPlatformWhatsAppSettings()).ownerBotGloballyEnabled) return false;
  const mentionedPhone = extractOwnerBotPhone(event.text);
  await enqueueOwnerBotMessage({
    messageId: event.messageId,
    phone: event.phone,
    text: sanitizeOwnerBotText(event.text),
    instanceName: event.instanceName,
    ...(mentionedPhone ? { mentionedPhone } : {}),
    ...(event.remoteJid ? { remoteJid: event.remoteJid } : {}),
    ...(event.media ? { media: event.media } : {}),
  });
  return true;
}
