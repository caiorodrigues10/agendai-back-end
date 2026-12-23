import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import type { BusinessSegment } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";
import { getFrontendUrl } from "@/shared/constants/env";
import { isModuleEnabled, type GatedModule } from "@/shared/segments/segmentGate";
import { evaluateBarbershopAccess } from "@/shared/services/barbershopAccessPolicy";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { getModuleLogger } from "@/shared/utils/logger";
import { isDemoTenant } from "@/modules/appointments/services/notifyClientCancellation";
import { EvolutionOwnerBotMessenger } from "./ownerBotMessenger";
import { ownerBotSafeLogError } from "./ownerBotPrivacy";

dayjs.extend(utc);
dayjs.extend(timezone);

/** Terça e sexta (0 = domingo), a partir das 10h e até as 18h no fuso do salão. */
const TIP_WEEKDAYS = [2, 5];
const FROM_HOUR = 10;
const UNTIL_HOUR = 18;

const logger = getModuleLogger("owner-bot:tips");

type Stat = "topClient" | "topService";

export type OwnerTip = {
  id: string;
  text: string;
  /** Caminho no painel (depois de /app/). */
  path: string;
  /** Tela que exige plano com painel completo. */
  dashboard?: boolean;
  module?: GatedModule;
  stat?: Stat;
};

/** A ordem daqui é a ordem de envio. Para criar uma dica nova, basta acrescentar. */
export const OWNER_TIPS: OwnerTip[] = [
  { id: "today", path: "overview", text: "📅 A tela *Hoje* mostra quem são os próximos clientes. Vale abrir antes de começar o dia." },
  { id: "frequent-clients", path: "clients", stat: "topClient", text: "⭐ Na aba *Clientes* você vê as visitas de cada um. Que tal um mimo para quem mais volta?" },
  { id: "finance", path: "finance", dashboard: true, text: "💰 No *Financeiro* você acompanha quanto entrou e quanto saiu, sem precisar de caderno." },
  { id: "inactive-clients", path: "clients", text: "👋 Em *Clientes* dá para ver quem não aparece há 30, 60 ou 90 dias e chamar de volta." },
  { id: "services", path: "services", stat: "topService", text: "✂️ Em *Serviços* você ajusta preços e duração. Revisar de vez em quando ajuda a agenda a encaixar melhor." },
  { id: "cash", path: "finance?view=cash", dashboard: true, text: "🧾 O *Caixa* ajuda a conferir o dinheiro do dia e registrar entradas e retiradas." },
  { id: "my-page", path: "link", text: "🔗 Em *Minha página* está o link para o cliente agendar sozinho. Coloque na bio do Instagram." },
  { id: "goals", path: "finance?view=goals", dashboard: true, text: "🎯 Em *Metas* você define um objetivo de faturamento e acompanha o quanto falta." },
  { id: "offers", path: "offers", module: "offers", text: "🏷️ Com *Promoções* você cria combos e descontos para movimentar os horários vazios." },
  { id: "reports", path: "reports", dashboard: true, text: "📊 Os *Relatórios* mostram como o negócio está indo ao longo do tempo." },
  { id: "team", path: "team", text: "👥 Em *Equipe* você cadastra seus profissionais e organiza quem atende o quê." },
  { id: "products", path: "products", dashboard: true, module: "products", text: "📦 Em *Produtos* você controla o estoque e registra as vendas do balcão." },
  { id: "profit", path: "profit", dashboard: true, text: "📈 A tela *Lucro* ajuda a enxergar o que sobra de verdade depois dos custos." },
  { id: "referrals", path: "referrals", text: "🎁 Em *Indicações* você pode convidar outros donos e ver os benefícios disponíveis." },
  { id: "briefing", path: "overview", text: 'Sabia que posso te mandar a agenda toda manhã? Responda *ligar o briefing às 7:30*.' },
  { id: "queue-how", path: "queue", text: "💈 Chegou cliente sem hora marcada? Envie *encaixe*. Depois é *chamar próximo* e *encerrar*." },
  { id: "queue-close", path: "queue", text: "🏁 No fim do expediente, envie *encerrar todas*. Eu mostro o resumo antes de fechar." },
  { id: "queue-leave", path: "queue", text: "🚪 Alguém desistiu de esperar? Envie *tirar da fila*. Nada é cobrado." },
];

/** Próxima dica depois da última enviada; ao chegar no fim, recomeça. */
export function nextTip(
  lastTipId: string | null | undefined,
  allowed: (tip: OwnerTip) => boolean
): OwnerTip | null {
  const last = OWNER_TIPS.findIndex((tip) => tip.id === lastTipId);
  for (let step = 1; step <= OWNER_TIPS.length; step++) {
    const tip = OWNER_TIPS[(last + step) % OWNER_TIPS.length];
    if (allowed(tip)) return tip;
  }
  return null;
}

export function isTipTime(now: Date, zone: string, lastTipAt?: Date | null): boolean {
  const local = dayjs(now).tz(zone);
  if (!TIP_WEEKDAYS.includes(local.day())) return false;
  if (local.hour() < FROM_HOUR || local.hour() >= UNTIL_HOUR) return false;
  return !lastTipAt || dayjs(lastTipAt).tz(zone).format("YYYY-MM-DD") !== local.format("YYYY-MM-DD");
}

export function buildTipMessage(input: {
  ownerName?: string | null;
  shopName: string;
  tip: OwnerTip;
  statLine?: string | null;
}): string {
  const name = input.ownerName?.trim().split(/\s+/)[0];
  return [
    `Oi${name ? `, ${name}` : ""}! Uma dica para a *${input.shopName}*:`,
    "",
    input.tip.text,
    ...(input.statLine ? ["", input.statLine] : []),
    "",
    `${getFrontendUrl()}/app/${input.tip.path}`,
    "",
    'Para não receber mais, responda "desligar dicas".',
  ].join("\n");
}

/** Dado real do salão para personalizar; sem dado, a dica vai sem a linha. */
async function statLine(barbershopId: string, stat: Stat, now: Date): Promise<string | null> {
  const where = {
    barbershopId,
    status: "COMPLETED" as const,
    date: { gte: dayjs(now).subtract(90, "day").toDate() },
  };
  if (stat === "topClient") {
    const [top] = await prisma.appointment.groupBy({
      by: ["customerName", "whatsapp"],
      where,
      _count: { id: true },
      orderBy: { _count: { id: "desc" } },
      take: 1,
    });
    return top && top._count.id > 1
      ? `Nos últimos 90 dias, quem mais voltou pela agenda foi *${top.customerName}* (${top._count.id} atendimentos).`
      : null;
  }
  const [top] = await prisma.appointment.groupBy({
    by: ["serviceId"],
    where,
    _count: { id: true },
    orderBy: { _count: { id: "desc" } },
    take: 1,
  });
  if (!top?.serviceId) return null;
  const service = await prisma.service.findUnique({
    where: { id: top.serviceId },
    select: { name: true },
  });
  return service
    ? `Seu serviço mais feito pela agenda nos últimos 90 dias: *${service.name}*.`
    : null;
}

export async function runOwnerTips(now: Date = new Date()): Promise<number> {
  const settings = await getPlatformWhatsAppSettings();
  if (settings.outboundPaused || !settings.ownerBotGloballyEnabled) return 0;

  const links = await prisma.ownerBotLink.findMany({
    where: { revokedAt: null, user: { active: true, role: "OWNER" }, barbershop: { active: true } },
    select: {
      barbershopId: true,
      userId: true,
      normalizedPhone: true,
      user: { select: { name: true } },
      barbershop: {
        select: {
          name: true,
          timezone: true,
          businessSegment: true,
          OwnerBotPreference: true,
        },
      },
    },
  });

  const shops = new Map<string, typeof links>();
  for (const link of links) {
    shops.set(link.barbershopId, [...(shops.get(link.barbershopId) ?? []), link]);
  }

  const messenger = new EvolutionOwnerBotMessenger();
  let sent = 0;
  for (const [barbershopId, owners] of shops) {
    try {
      const shop = owners[0].barbershop;
      const prefs = shop.OwnerBotPreference;
      if (isDemoTenant(barbershopId)) continue;
      if (prefs && (!prefs.enabled || prefs.blocked || !prefs.tipsEnabled)) continue;
      if (!isTipTime(now, shop.timezone || "America/Sao_Paulo", prefs?.lastTipAt)) continue;

      const access = (userId: string, requirements: Array<"SUBSCRIPTION" | "DASHBOARD">) =>
        evaluateBarbershopAccess({ barbershopId, userId, role: "OWNER", requirements, now });

      const eligible: typeof owners = [];
      for (const owner of owners) {
        if ((await access(owner.userId, ["SUBSCRIPTION"])).allowed) eligible.push(owner);
      }
      if (!eligible.length) continue;

      const hasDashboard = (await access(eligible[0].userId, ["DASHBOARD"])).allowed;
      const tip = nextTip(
        prefs?.lastTipId,
        (item) =>
          (!item.dashboard || hasDashboard) &&
          (!item.module || isModuleEnabled(shop.businessSegment as BusinessSegment, item.module))
      );
      if (!tip) continue;

      const extra = tip.stat ? await statLine(barbershopId, tip.stat, now) : null;
      let delivered = false;
      const phones = new Set<string>();
      for (const owner of eligible) {
        if (phones.has(owner.normalizedPhone)) continue;
        phones.add(owner.normalizedPhone);
        const ok = await messenger.send(
          owner.normalizedPhone,
          buildTipMessage({ ownerName: owner.user.name, shopName: shop.name, tip, statLine: extra })
        );
        delivered = delivered || Boolean(ok);
      }
      // Sem nenhuma entrega, a mesma dica é tentada de novo na próxima rodada.
      if (!delivered) continue;

      const data = { lastTipId: tip.id, lastTipAt: now };
      await prisma.ownerBotPreference.upsert({
        where: { barbershopId },
        create: { barbershopId, ...data },
        update: data,
      });
      sent += 1;
    } catch (err) {
      logger.warn({ err: ownerBotSafeLogError(err), barbershopId }, "Falha ao enviar dica ao dono");
    }
  }
  return sent;
}
