/**
 * Robô de contatos, quarta fonte: o site do próprio salão. Para quem está no
 * Overture sem celular, procura o link de WhatsApp publicado no site.
 * Lê poucas páginas, devagar, e respeita o robots.txt.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { normalizeLeadPhone } from "./outreachText";
import { saveContacts, type ReceitaContact } from "./receitaImport";

export interface Site {
  url: string;
  name: string | null;
  category: ReceitaContact["category"];
}

const PREFIX = "site:";
const STATE_ID = "sites";
const PER_STEP = 30;
const MAX_BYTES = 500_000;
const AGENT = "AgendaJa-contact-finder/1.0";
// Redes sociais exigem login ou proíbem leitura automática.
const SKIP = /(^|\.)(instagram|facebook|fb|tiktok|twitter|x|youtube|linkedin|google)\.(com|me|br|com\.br)$/i;

const table = async () => (await import("@/libs/prismaClient")).prisma.outreachSetting;

export function siteUrl(raw: string): string | null {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (url.port || url.username || !url.hostname.includes(".") || isIP(url.hostname)) return null;
    return SKIP.test(url.hostname) || /(^|\.)(wa\.me|whatsapp\.com)$/i.test(url.hostname) ? null : url.href;
  } catch {
    return null;
  }
}

export async function queueSites(sites: Site[]): Promise<void> {
  if (!sites.length) return;
  const id = `${PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const data = { sites: sites.map((s) => ({ ...s })) };
  await (await table()).upsert({ where: { id }, create: { id, data }, update: { data } });
}

/** Só celular brasileiro publicado em link de WhatsApp. */
export function whatsappNumbers(html: string): string[] {
  const links = html.matchAll(/(?:wa\.me\/|(?:api\.whatsapp\.com\/send\/?|whatsapp:\/\/send)\?(?:[^"'\s<>]*?&(?:amp;)?)?phone=)(?:\+|%2B)?(\d{10,13})/gi);
  const found = [...links].map((m) => normalizeLeadPhone(m[1])).filter((p): p is string => p?.length === 13 && p.startsWith("55"));
  return [...new Set(found)];
}

export function allowed(robots: string, path: string): boolean {
  let applies = false;
  let inRules = false;
  for (const line of robots.split("\n")) {
    const [, key = "", value = ""] = /^\s*([\w-]+)\s*:\s*([^#]*)/.exec(line) ?? [];
    const name = key.toLowerCase();
    if (name === "user-agent") {
      if (inRules) applies = false;
      inRules = false;
      const agent = value.trim().toLowerCase();
      applies ||= agent === "*" || agent.startsWith("agendaja");
    } else if (name) {
      inRules = true;
      const rule = value.trim().split("*")[0];
      if (applies && name === "disallow" && rule && path.startsWith(rule)) return false;
    }
  }
  return true;
}

const PRIVATE = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::|f[cd]|fe80)/i;

/** O endereço vem de base pública: nunca acessa a rede interna. */
async function isPublic(host: string): Promise<boolean> {
  const found = await lookup(host, { all: true }).catch(() => []);
  return found.length > 0 && found.every((a) => !PRIVATE.test(a.address));
}

async function download(start: string): Promise<{ url: string; body: string } | null> {
  let url = start;
  for (let hop = 0; hop < 4; hop++) {
    const target = siteUrl(url);
    if (!target || !(await isPublic(new URL(target).hostname))) return null;
    const response = await fetch(target, { redirect: "manual", headers: { "User-Agent": AGENT }, signal: AbortSignal.timeout(10_000) });
    const next = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && next) {
      url = new URL(next, target).href;
      continue;
    }
    if (!response.ok || !response.body) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= MAX_BYTES) break;
    }
    return { url: target, body: Buffer.concat(chunks).toString("utf8") };
  }
  return null;
}

/** Página inicial e até duas páginas de contato do mesmo site. */
export async function readSite(address: string): Promise<string[]> {
  const origin = new URL(address).origin;
  const robots = (await download(`${origin}/robots.txt`).catch(() => null))?.body ?? "";
  if (!allowed(robots, new URL(address).pathname)) return [];
  const home = await download(address);
  if (!home) return [];
  let numbers = whatsappNumbers(home.body);
  if (!numbers.length) {
    const links = [...home.body.matchAll(/href=["']([^"'#]*(?:contato|contact|fale)[^"'#]*)["']/gi)].flatMap((m) => {
      try {
        const link = new URL(m[1], home.url);
        return link.origin === new URL(home.url).origin && allowed(robots, link.pathname) ? [link.href] : [];
      } catch {
        return [];
      }
    });
    for (const link of [...new Set(links)].slice(0, 2)) {
      const page = await download(link).catch(() => null);
      numbers = whatsappNumbers(page?.body ?? "");
      if (numbers.length) break;
    }
  }
  // Muitos números na mesma página costumam ser de um portal, não de um salão.
  return numbers.length > 3 ? [] : numbers;
}

export async function getSitesStatus() {
  const data = ((await (await table()).findUnique({ where: { id: STATE_ID } }))?.data ?? {}) as { read?: number; added?: number; lastRunAt?: number };
  return { read: data.read ?? 0, added: data.added ?? 0, lastRunAt: data.lastRunAt ?? null };
}

export async function readSitesStep(pauseMs = 2_000): Promise<void> {
  const settings = await table();
  const [row] = await settings.findMany({ where: { id: { startsWith: PREFIX } }, orderBy: { id: "asc" }, take: 1 });
  if (!row) return;
  let sites = (row.data as unknown as { sites: Site[] }).sites;
  for (const site of sites.slice(0, PER_STEP)) {
    // Site fora do ar não é falha do robô.
    const phones = await readSite(site.url).catch(() => []);
    const added = await saveContacts(phones.map((phone) => ({ phone, name: site.name, category: site.category })), "Site do salão");
    sites = sites.slice(1);
    if (sites.length) await settings.update({ where: { id: row.id }, data: { data: { sites: sites.map((s) => ({ ...s })) } } });
    else await settings.delete({ where: { id: row.id } });
    const before = await getSitesStatus();
    const data = { read: before.read + 1, added: before.added + added, lastRunAt: Date.now() };
    await settings.upsert({ where: { id: STATE_ID }, create: { id: STATE_ID, data }, update: { data } });
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}
