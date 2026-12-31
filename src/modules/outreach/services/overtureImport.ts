/**
 * Robô de contatos, terceira fonte: Overture Maps, cadastro aberto de empresas
 * (licença CDLA Permissive 2.0) com dados publicados por Meta, Microsoft e outros.
 * Lê só os blocos que cobrem o Brasil, em fatias pequenas, e retoma da linha em que parou.
 */
import * as zlib from "node:zlib";
import { getModuleLogger } from "@/shared/utils/logger";
import { categoryOf } from "./contactFinder";
import { markClosed } from "./funnel";
import { MemoryPause, memoryPause } from "./finderMemory";
import { normalizeLeadPhone } from "./outreachText";
import { saveContacts, type ReceitaContact } from "./receitaImport";
import { queueSites, siteUrl, type Site } from "./siteImport";

const logger = getModuleLogger("outreach:overture");
const CATALOG = "https://stac.overturemaps.org/catalog.json";
const BUCKET = "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com";
const STATE_ID = "overture3";
const COLUMNS = ["names", "phones", "websites", "basic_category", "taxonomy", "addresses", "operating_status", "confidence", "sources"];
// Retângulo que cobre o Brasil: oeste, leste, sul, norte.
const [WEST, EAST, SOUTH, NORTH] = [-74, -34, -34, 6];
const TURN_MS = 4 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
// Linhas transformadas em objetos por vez: é o que limita a memória.
const SLICE_ROWS = 5_000;
const MAX_CRASHES = 3;

interface Place {
  names?: { primary?: string | null } | null;
  phones?: string[] | null;
  websites?: string[] | null;
  basic_category?: string | null;
  taxonomy?: { primary?: string | null } | null;
  addresses?: Array<{ country?: string | null }> | null;
  operating_status?: string | null;
  confidence?: number | null;
  sources?: Array<{ update_time?: string | null }> | null;
}

const YEAR_MS = 365 * 24 * 60 * 60_000;

/** Existência quase certa e cadastro mexido no último ano. */
export function isStrong(place: Place, now = Date.now()): boolean {
  const updated = Math.max(0, ...(place.sources ?? []).map((s) => Date.parse(s.update_time ?? "") || 0));
  return (place.confidence ?? 0) >= 0.8 && now - updated <= YEAR_MS;
}

interface State {
  release?: string;
  file?: number;
  files?: number;
  group?: number;
  /** Linhas já salvas do bloco atual. */
  row?: number;
  /** Leituras iniciadas que terminaram em queda do serviço. */
  crashes?: number;
  added?: number;
  lastRunAt?: number;
  error?: string | null;
}

function categoryFor(place: Place): ReceitaContact["category"] | null {
  const kind = `${place.taxonomy?.primary ?? ""} ${place.basic_category ?? ""}`;
  const has = (words: string) => new RegExp(`(^|[_ ])(${words})([_ ]|$)`).test(kind);
  // Loja, escola e pet ficam de fora.
  if (has("supply|supplier|store|school|wholesaler|pet")) return null;
  const nails = has("nail|nails");
  if (!nails && !has("barber|hair|beauty|spa|spas|lash|eyelash|eyebrow|brow|skin|waxing|makeup")) return null;
  if (nails) return "cat-nailstudio";
  if (has("barber")) return "global";
  return categoryOf({ name: place.names?.primary ?? "" }) ?? (has("hair") ? "cat-hairsalon" : "cat-beautystudio");
}

/** Celulares de um lugar do ramo, no Brasil e não fechado. */
export function pickPlace(place: Place): Omit<ReceitaContact, "company">[] {
  if (place.addresses?.[0]?.country !== "BR" || /closed/.test(place.operating_status ?? "")) return [];
  const category = categoryFor(place);
  if (!category) return [];
  const phones = (place.phones ?? []).flatMap((raw) => {
    let phone = normalizeLeadPhone(raw);
    // Cadastros antigos têm o celular sem o 9 da frente.
    if (phone?.length === 12) phone = `${phone.slice(0, 4)}9${phone.slice(4)}`;
    return phone?.length === 13 ? [phone] : [];
  });
  const strong = isStrong(place) ? { signals: ["overture_forte"] } : {};
  return [...new Set(phones)].map((phone) => ({ phone, category, name: place.names?.primary?.slice(0, 160) ?? null, ...strong }));
}

/** Celulares de um lugar do Brasil marcado como fechado de vez. */
export function closedPhones(place: Place): string[] {
  if (place.addresses?.[0]?.country !== "BR" || place.operating_status !== "permanently_closed") return [];
  return (place.phones ?? []).flatMap((raw) => {
    const phone = normalizeLeadPhone(raw);
    return phone?.length === 13 ? [phone] : [];
  });
}

/** Lugar do ramo sem celular na base, mas com site próprio. */
export function pickSite(place: Place): Site[] {
  if (place.addresses?.[0]?.country !== "BR" || /closed/.test(place.operating_status ?? "")) return [];
  const category = categoryFor(place);
  const url = place.websites?.map(siteUrl).find((u): u is string => Boolean(u));
  if (!category || !url || pickPlace(place).length) return [];
  return [{ url, category, name: place.names?.primary?.slice(0, 160) ?? null }];
}

const text = async (url: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Overture respondeu ${response.status}`);
  return response.text();
};

export async function latestRelease(): Promise<string> {
  const latest = (JSON.parse(await text(CATALOG)) as { latest?: string }).latest;
  if (!latest) throw new Error("Overture sem versão publicada no catálogo");
  return latest;
}

async function listFiles(release: string): Promise<string[]> {
  const xml = await text(`${BUCKET}/?list-type=2&prefix=release/${release}/theme=places/type=place/`);
  const files = [...xml.matchAll(/<Key>([^<]+\.parquet)<\/Key>/g)].map((m) => `${BUCKET}/${m[1]}`).sort();
  if (!files.length) throw new Error("Overture sem arquivos de lugares");
  return files;
}

type Source = import("hyparquet").AsyncBuffer;
type Range = { rowStart: number; rowEnd: number };

/**
 * Guarda os bytes (ainda compactados) do bloco atual, para as fatias dele não
 * baixarem tudo de novo. `clear` solta a memória ao trocar de bloco.
 */
function remember(file: Source) {
  const parts = new Map<string, Promise<ArrayBuffer>>();
  return {
    byteLength: file.byteLength,
    slice(start: number, end?: number) {
      const key = `${start}-${end}`;
      let part = parts.get(key);
      if (!part) {
        part = Promise.resolve(file.slice(start, end));
        parts.set(key, part);
        part.catch(() => parts.delete(key));
      }
      return part;
    },
    clear: () => parts.clear(),
  };
}

/** Abre um arquivo e devolve os blocos que podem ter lugares no Brasil. */
export async function openPlaces(source: Source) {
  const { parquetMetadataAsync, parquetReadObjects } = await import("hyparquet");
  const { compressors } = await import("hyparquet-compressors");
  // O descompactador do próprio Node gasta menos memória que o de JavaScript.
  const zstd = (zlib as { zstdDecompressSync?: (input: Uint8Array) => Uint8Array }).zstdDecompressSync;
  const decoders = zstd ? { ...compressors, ZSTD: (input: Uint8Array) => zstd(input) } : compressors;
  const file = remember(source);
  const metadata = await parquetMetadataAsync(file);
  // Pede só as colunas que o arquivo tem.
  const present = new Set(metadata.schema.map((field) => field.name));
  const columns = COLUMNS.filter((name) => present.has(name));
  let start = 0;
  const groups = metadata.row_groups.flatMap((group) => {
    const rows = Number(group.num_rows);
    const range = { rowStart: start, rowEnd: start + rows };
    start += rows;
    const stat = (axis: string, key: "min_value" | "max_value") =>
      group.columns.find((c) => c.meta_data?.path_in_schema.join(".") === `bbox.${axis}`)?.meta_data?.statistics?.[key] as number | undefined;
    const outside =
      (stat("xmin", "min_value") ?? WEST) > EAST || (stat("xmin", "max_value") ?? EAST) < WEST ||
      (stat("ymin", "min_value") ?? SOUTH) > NORTH || (stat("ymin", "max_value") ?? NORTH) < SOUTH;
    return outside ? [] : [range];
  });
  return {
    groups,
    release: file.clear,
    read: (range: Range) =>
      parquetReadObjects({ file, metadata, compressors: decoders, columns, useOffsetIndex: true, ...range }) as Promise<Place[]>,
  };
}

// Sem prazo, um pedido parado travaria o robô para sempre.
const limitedFetch: typeof fetch = (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(5 * 60_000) });

export async function importOvertureStep(now = Date.now()): Promise<void> {
  const table = (await import("@/libs/prismaClient")).prisma.outreachSetting;
  let state = ((await table.findUnique({ where: { id: STATE_ID } }))?.data ?? {}) as State;
  const done = Boolean(state.files) && (state.file ?? 0) >= (state.files ?? 0);
  if ((done || state.error) && now - (state.lastRunAt ?? 0) < (done ? DAY_MS : 30 * 60_000)) return;
  const save = async (changes: State) => {
    state = { ...state, ...changes };
    const data = { ...state };
    await table.upsert({ where: { id: STATE_ID }, create: { id: STATE_ID, data }, update: { data } });
  };
  const checkMemory = () => {
    const pause = memoryPause();
    if (pause) throw new MemoryPause(pause);
  };

  try {
    await save({ lastRunAt: now });
    checkMemory();
    const release = await latestRelease();
    if (release !== state.release) await save({ release, file: 0, group: 0, row: 0, files: 0, crashes: 0 });
    const files = await listFiles(release);
    await save({ files: files.length, error: null });

    const { asyncBufferFromUrl } = await import("hyparquet");
    const until = Date.now() + TURN_MS;
    while ((state.file ?? 0) < files.length && Date.now() < until) {
      // Caiu várias vezes no mesmo ponto: pula o bloco em vez de travar.
      if ((state.crashes ?? 0) >= MAX_CRASHES) {
        await save({ group: (state.group ?? 0) + 1, row: 0, crashes: 0 });
        logger.warn({ file: state.file, group: state.group }, "Bloco do Overture pulado depois de quedas seguidas");
      }
      await save({ crashes: (state.crashes ?? 0) + 1 });
      const places = await openPlaces(await asyncBufferFromUrl({ url: files[state.file ?? 0], fetch: limitedFetch }));
      for (let index = state.group ?? 0; index < places.groups.length && Date.now() < until; index++) {
        const group = places.groups[index];
        for (let from = group.rowStart + (state.row ?? 0); from < group.rowEnd && Date.now() < until; from += SLICE_ROWS) {
          const to = Math.min(from + SLICE_ROWS, group.rowEnd);
          const rows = await places.read({ rowStart: from, rowEnd: to });
          const contacts = rows.flatMap(pickPlace);
          await markClosed(rows.flatMap(closedPhones));
          await queueSites(rows.flatMap(pickSite));
          const added = await saveContacts(contacts, "Overture Maps");
          await save({ row: to - group.rowStart, added: (state.added ?? 0) + added, crashes: 0, lastRunAt: now });
          // Só pausa depois de salvar: cada tentativa avança.
          checkMemory();
        }
        if ((state.row ?? 0) < group.rowEnd - group.rowStart) break;
        places.release();
        await save({ group: index + 1, row: 0 });
        logger.info({ file: state.file, group: index + 1, added: state.added }, "Bloco do Overture concluído");
      }
      await save({ crashes: 0 });
      if ((state.group ?? 0) >= places.groups.length) await save({ file: (state.file ?? 0) + 1, group: 0, row: 0 });
    }
  } catch (error) {
    // Erro tratado não é queda do serviço.
    await save({ error: (error as Error).message.slice(0, 300), crashes: 0, lastRunAt: now });
    if (error instanceof MemoryPause) return logger.warn(error.message);
    throw error;
  }
}
