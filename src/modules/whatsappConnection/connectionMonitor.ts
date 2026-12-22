/**
 * Vigia as conexões do WhatsApp e avisa quando caem.
 * - Instância da plataforma (robô): avisa os administradores por e-mail.
 * - Instância de cada salão: avisa o dono por push, e-mail e pelo robô.
 */
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import { prisma } from "@/libs/prismaClient";
import { countStreak } from "@/shared/services/humanPause";
import { fetchEvolutionConnectionStateStrict } from "@/shared/services/evolutionApiService";
import { enqueueEmail } from "@/shared/infra/queue";
import { sendPushToBarbershop } from "@/modules/notifications/services/pushNotificationService";
import { queueOwnerAlert } from "@/modules/whatsappOwnerBot/ownerAlertSender";
import { requestContext } from "@/shared/infra/http/requestContext";
import { getShopTimezone } from "@/modules/financial/ledger/shopTime";
import { getFrontendUrl } from "@/shared/constants/env";
import { getModuleLogger } from "@/shared/utils/logger";

dayjs.extend(utc);
dayjs.extend(timezone);

const logger = getModuleLogger("whatsapp:connection-monitor");

/** Com checagem a cada 5 min: avisa na 2ª falha seguida (~10 min). */
const FIRST_ALERT = 2;
/** Lembretes do salão: cerca de 1 por dia (só há checagem das 8h às 20h), no máximo 3 avisos. */
const SHOP_ALERTS = [FIRST_ALERT, FIRST_ALERT + 144, FIRST_ALERT + 288];
/** Robô fora: repete a cada 6 horas até voltar. */
const PLATFORM_REPEAT = 72;
/** A contagem precisa sobreviver à noite sem checagens. */
const STREAK_TTL = 24 * 60 * 60;

type State = "open" | "down" | "unknown";

async function connectionState(instance: string): Promise<State> {
  try {
    return (await fetchEvolutionConnectionStateStrict(instance)) === "open" ? "open" : "down";
  } catch {
    // Evolution sem resposta não prova que o número caiu.
    return "unknown";
  }
}

async function emailDisconnected(
  people: Array<{ email: string | null; name: string }>,
  scopeName: string,
  panelPath: string,
  key: string
): Promise<void> {
  for (const person of people) {
    if (!person.email) continue;
    await enqueueEmail({
      kind: "whatsapp_disconnected",
      email: person.email,
      name: person.name,
      scopeName,
      panelUrl: `${getFrontendUrl()}${panelPath}`,
      deduplicationKey: `${key}:${person.email}`,
    });
  }
}

export async function checkPlatformConnection(now: Date = new Date()): Promise<boolean> {
  const instance = process.env.EVOLUTION_INSTANCE_NAME?.trim();
  if (!instance) return false;
  // Para o robô, Evolution fora do ar também conta: ninguém recebe resposta.
  const down = (await connectionState(instance)) !== "open";
  const streak = await countStreak("wa-monitor:platform", down, STREAK_TTL);
  if (!down || streak < FIRST_ALERT || (streak - FIRST_ALERT) % PLATFORM_REPEAT !== 0) return false;

  logger.error({ instance }, "WhatsApp da plataforma desconectado");
  const admins = await prisma.user.findMany({
    where: { role: "MASTER_ADMIN", active: true, deletedAt: null },
    select: { email: true, name: true },
  });
  await emailDisconnected(
    admins,
    "o número do assistente do AgendaJá",
    "/admin",
    `wa-down:platform:${now.toISOString().slice(0, 13)}`
  );
  return true;
}

async function alertShop(shop: { id: string; name: string }, today: string, streak: number) {
  const message =
    "O WhatsApp do estabelecimento está desconectado. Clientes não estão recebendo mensagens. Reconecte pelo painel.";
  const key = `wa-down:${shop.id}:${today}:${streak}`;
  // Cada canal é independente: a falha de um não impede os outros.
  const results = await Promise.allSettled([
    sendPushToBarbershop(shop.id, {
      title: "WhatsApp desconectado",
      body: message,
      url: "/app/settings",
      tag: "whatsapp-disconnected",
    }),
    requestContext.run({ barbershopId: shop.id }, () =>
      queueOwnerAlert(shop.id, {
        type: "INSTANCE_OFFLINE",
        key,
        message: `*Alerta: WhatsApp do salão desconectado*\n\n${message}`,
        sourceId: shop.id,
      })
    ),
    prisma.user
      .findMany({
        where: { barbershopId: shop.id, role: "OWNER", active: true, deletedAt: null },
        select: { email: true, name: true },
      })
      .then((owners: Array<{ email: string | null; name: string }>) =>
        emailDisconnected(owners, shop.name, "/app/settings", key)
      ),
  ]);
  for (const result of results) {
    if (result.status === "rejected") {
      logger.warn({ err: result.reason, barbershopId: shop.id }, "Canal do alerta falhou");
    }
  }
}

export async function checkShopConnections(now: Date = new Date()): Promise<number> {
  // O painel apaga o nome da instância ao desconectar de propósito,
  // então nome preenchido e conexão fechada é queda.
  const shops: Array<{ id: string; name: string; evolutionInstanceName: string | null }> =
    await prisma.barbershop.findMany({
      where: { active: true, evolutionInstanceName: { not: null } },
      select: { id: true, name: true, evolutionInstanceName: true },
    });
  let alerted = 0;

  for (const shop of shops) {
    try {
      const local = dayjs(now).tz(await getShopTimezone(shop.id));
      if (local.hour() < 8 || local.hour() >= 20) continue;
      const state = await connectionState(shop.evolutionInstanceName!.trim());
      if (state === "unknown") continue;
      const streak = await countStreak(`wa-monitor:${shop.id}`, state === "down", STREAK_TTL);
      if (state !== "down" || !SHOP_ALERTS.includes(streak)) continue;
      await alertShop(shop, local.format("YYYY-MM-DD"), streak);
      alerted += 1;
    } catch (err) {
      logger.warn({ err, barbershopId: shop.id }, "Conexão do salão não verificada");
    }
  }
  return alerted;
}
