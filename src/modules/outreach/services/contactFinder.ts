/**
 * Robô de contatos: a cada hora consulta um estado no OpenStreetMap (dados abertos)
 * e salva os celulares de barbearias e de manicure e pedicure. Depois do último
 * estado volta ao primeiro e pega o que foi cadastrado desde a volta anterior.
 * Só adiciona à lista de contatos; não envia mensagem.
 */
import { container } from "tsyringe";
import { getModuleLogger } from "@/shared/utils/logger";
import { ImportLeadsUseCase } from "../useCases/ImportLeadsUseCase";
import { memoryPause } from "./finderMemory";
import { normalizeLeadPhone } from "./outreachText";

const logger = getModuleLogger("outreach:finder");

export const STATES = [
  "SP", "MG", "RJ", "BA", "PR", "RS", "PE", "CE", "PA", "SC", "GO", "MA", "AM", "ES",
  "PB", "MT", "RN", "PI", "AL", "DF", "MS", "SE", "RO", "TO", "AC", "AP", "RR",
];

// A instância principal pede volume baixo de uso automático: 1 consulta por hora fica bem abaixo.
const INTERVAL_MS = 60 * 60_000;
const SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
// Chave nova: recomeça a volta pelos estados com o filtro ampliado.
const STATE_ID = "finder3";

type Tags = Record<string, string | undefined>;
export interface FoundContact {
  phone: string;
  name: string | null;
  category: "global" | "cat-nailstudio" | "cat-hairsalon" | "cat-beautystudio";
  signals?: string[];
}

const PHONE_KEYS = ["contact:whatsapp", "whatsapp", "contact:mobile", "mobile", "contact:phone", "phone"];
const NAILS = /manicure|pedicure|esmalt|\bunhas?\b|nail/i;
const BARBER = /barbe|barber/i;

export function categoryOf(tags: Tags): FoundContact["category"] | null {
  const name = tags.name ?? "";
  if (/\bnails\b/.test(tags.beauty ?? "") || NAILS.test(name)) return "cat-nailstudio";
  if (/barber/.test(tags.hairdresser ?? "") || BARBER.test(name)) return "global";
  return null;
}

/** Só celular: telefone fixo quase sempre falha no envio. */
function mobileOf(tags: Tags): string | null {
  for (const key of PHONE_KEYS) {
    for (const raw of (tags[key] ?? "").split(/[;,/]/)) {
      // Em links wa.me o número vem antes do "?".
      const phone = normalizeLeadPhone(raw.replace(/^.*(wa\.me\/|phone=)/, "").split(/[?&]/)[0]);
      if (phone?.length === 13) return phone;
    }
  }
  return null;
}

export function pickContacts(elements: Array<{ tags?: Tags }>): FoundContact[] {
  return elements.flatMap(({ tags = {} }) => {
    // Sem nome que indique o ramo, vale o tipo marcado no mapa.
    const category = categoryOf(tags) ?? (tags.shop === "hairdresser" ? "cat-hairsalon" : "cat-beautystudio");
    const phone = mobileOf(tags);
    return phone ? [{ phone, category, name: tags.name?.slice(0, 160) ?? null }] : [];
  });
}

async function fetchState(uf: string): Promise<Array<{ tags?: Tags }>> {
  const query = `[out:json][timeout:60];area["ISO3166-2"="BR-${uf}"]->.a;nwr["shop"~"^(hairdresser|beauty)$"][~"^(contact:)?(phone|mobile|whatsapp)$"~"."](area.a);out tags;`;
  let failure = "";
  for (const url of SERVERS) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "User-Agent": "AgendaJa-contact-finder/1.0", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ data: query }).toString(),
        signal: AbortSignal.timeout(90_000),
      });
      if (!response.ok) throw new Error(`resposta ${response.status}`);
      const body = (await response.json()) as { elements?: Array<{ tags?: Tags }>; remark?: string };
      // Consulta interrompida no servidor volta com 200 e um aviso.
      if (body.remark?.includes("error")) throw new Error(body.remark);
      return body.elements ?? [];
    } catch (error) {
      failure = `${new URL(url).host}: ${(error as Error).message}`;
    }
  }
  throw new Error(`Busca de contatos em ${uf} falhou (${failure})`);
}

export async function findContactsStep(now = Date.now()): Promise<void> {
  const table = (await import("@/libs/prismaClient")).prisma.outreachSetting;
  const row = await table.findUnique({ where: { id: STATE_ID } });
  const saved = (row?.data ?? {}) as { next?: number; lastRunAt?: number };
  // A folga evita que o ciclo de 5 min empurre a busca para 65 min.
  if (now - (saved.lastRunAt ?? 0) < INTERVAL_MS - 60_000) return;

  // Sem memória livre, o estado fica para o próximo ciclo.
  const pause = memoryPause();
  if (pause) return logger.warn(pause);

  const index = (saved.next ?? 0) % STATES.length;
  const uf = STATES[index];
  // Grava antes de buscar: um estado com erro não trava a fila nem repete sem parar.
  const data = { next: (index + 1) % STATES.length, lastRunAt: now };
  await table.upsert({ where: { id: STATE_ID }, create: { id: STATE_ID, data }, update: { data } });

  const contacts = pickContacts(await fetchState(uf));
  const importer = container.resolve(ImportLeadsUseCase);
  let added = 0;
  for (const category of ["global", "cat-nailstudio", "cat-hairsalon", "cat-beautystudio"] as const) {
    const leads = contacts.filter((c) => c.category === category);
    if (leads.length) added += (await importer.execute({ category, leads, source: `OpenStreetMap ${uf}` })).imported;
  }
  logger.info({ uf, found: contacts.length, added }, "Busca de contatos concluída");
}
