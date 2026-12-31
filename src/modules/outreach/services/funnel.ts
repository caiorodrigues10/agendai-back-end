/**
 * Funil: separa os números pela chance de o salão estar funcionando.
 * Nenhuma base garante que está aberto hoje; o nível soma os sinais que existem.
 *   3 certeira: site do próprio salão, cadastro recente no Overture, mapa e Overture juntos ou contato manual
 *   2 provável: só o mapa ou só o Overture
 *   1 sem confirmação: nenhum sinal de funcionamento, com ou sem CNPJ
 *   0 fechado: marcado como fechado de vez
 * A fila recebe apenas o nível escolhido no painel (padrão: certeiras).
 */
export type MinLevel = 1 | 2 | 3;
export const DEFAULT_MIN_LEVEL: MinLevel = 3;
const SETTING_ID = "funnel";
// O CNPJ não entra: barbearia com ou sem CNPJ é avaliada pelos mesmos sinais.
const SOURCES = ["overture", "osm"];

export function signalOf(source?: string | null): string {
  if (source?.startsWith("OpenStreetMap")) return "osm";
  if (source === "Receita Federal") return "receita";
  if (source === "Overture Maps") return "overture";
  if (source === "Site do salão") return "site";
  return "manual";
}

export function levelOf(signals: string[]): number {
  if (signals.includes("fechado")) return 0;
  const strong = ["site", "manual", "overture_forte"].some((s) => signals.includes(s));
  if (strong || SOURCES.filter((s) => signals.includes(s)).length >= 2) return 3;
  return signals.includes("osm") || signals.includes("overture") ? 2 : 1;
}

const db = async () => (await import("@/libs/prismaClient")).prisma;

export async function getMinLevel(): Promise<MinLevel> {
  const row = await (await db()).outreachSetting.findUnique({ where: { id: SETTING_ID } });
  const min = (row?.data as { min?: number } | undefined)?.min;
  return min === 1 || min === 2 || min === 3 ? min : DEFAULT_MIN_LEVEL;
}

/** Tira da fila quem está abaixo do nível e ainda não teve tentativa. O contato continua salvo. */
export async function pruneQueue(min: MinLevel): Promise<void> {
  const prisma = await db();
  const campaigns = await prisma.outreachCampaign.findMany({
    where: { status: { in: ["RUNNING", "PAUSED"] } },
    select: { id: true },
  });
  for (const { id: campaignId } of campaigns) {
    const { count } = await prisma.outreachCampaignRecipient.deleteMany({
      where: { campaignId, status: "PENDING", attemptedAt: null, lead: { score: { lt: min } } },
    });
    if (!count) continue;
    const recipientCount = await prisma.outreachCampaignRecipient.count({ where: { campaignId } });
    await prisma.outreachCampaign.update({ where: { id: campaignId }, data: { recipientCount } });
  }
}

export async function saveMinLevel(min: MinLevel): Promise<void> {
  const data = { min };
  await (await db()).outreachSetting.upsert({ where: { id: SETTING_ID }, create: { id: SETTING_ID, data }, update: { data } });
  await pruneQueue(min);
}

/** Quantos contatos ainda não chamados há em cada nível. */
export async function getFunnel(category?: string) {
  const prisma = await db();
  const rows = await prisma.outreachLead.groupBy({
    by: ["score"],
    where: { status: "NEW", ...(category ? { category } : {}) },
    _count: { _all: true },
  });
  const count = (score: number) => rows.find((r) => r.score === score)?._count._all ?? 0;
  return { minLevel: await getMinLevel(), counts: { certeira: count(3), provavel: count(2), semConfirmacao: count(1), fechado: count(0) } };
}

/** Número que já existia e apareceu de novo: junta os sinais e refaz o nível. */
export function mergeSignals(current: string[], extra: string[]): string[] | null {
  const merged = [...new Set([...current, ...extra])].sort();
  return merged.length === current.length ? null : merged;
}

/** Só altera quem já está na lista: número fechado não é cadastrado. */
export async function markClosed(phones: string[]): Promise<void> {
  if (!phones.length) return;
  const prisma = await db();
  const found = await prisma.outreachLead.findMany({ where: { phone: { in: phones }, score: { gt: 0 } }, select: { id: true, signals: true } });
  for (const { id, signals } of found) {
    await prisma.outreachLead.update({ where: { id }, data: { score: 0, signals: [...signals, "fechado"] } });
  }
}
