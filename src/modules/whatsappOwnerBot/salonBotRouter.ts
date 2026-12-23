import { extractOwnerBotPhone } from "./commands/extractors";
import { enqueueOwnerBotMessage } from "@/shared/infra/queue/ownerBotQueue";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { parseEvolutionWebhook } from "@/shared/services/evolutionWebhook";
import { sanitizeOwnerBotText } from "./ownerBotPrivacy";
import { findSalonScope } from "./salonBot";
import { getShopOpenState } from "@/modules/barbershops/utils/getShopOpenState";

export async function routeToSalonBot(body: unknown): Promise<boolean> {
  const event = parseEvolutionWebhook(body);
  if (event.type === "IGNORED") return false;
  const scope = await findSalonScope(event.instanceName, event.phone).catch(() => null);
  if (!scope || !(await getPlatformWhatsAppSettings()).ownerBotGloballyEnabled) return false;
  // Fora do expediente o bot do salão fica mudo. A mensagem é consumida aqui para
  // não cair no atendente de clientes. Se a consulta falhar, o bot segue atendendo.
  const state = await getShopOpenState(scope.barbershopId).catch(() => null);
  if (state && !state.open) return true;
  const mentionedPhone = extractOwnerBotPhone(event.text);
  await enqueueOwnerBotMessage({
    messageId: event.messageId,
    phone: event.phone,
    text: sanitizeOwnerBotText(event.text),
    instanceName: event.instanceName,
    ...(event.sentAt ? { receivedAt: event.sentAt } : {}),
    ...(mentionedPhone ? { mentionedPhone } : {}),
    ...(event.remoteJid ? { remoteJid: event.remoteJid } : {}),
    ...(event.media ? { media: event.media } : {}),
  });
  return true;
}
