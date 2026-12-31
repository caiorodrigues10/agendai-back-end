/**
 * Robô de contatos, segunda fonte: a base pública de CNPJ da Receita Federal.
 * Lê um dos 10 arquivos de estabelecimentos por vez, direto da internet (sem
 * gravar em disco), e salva os celulares de empresas de beleza ativas. O nome
 * separa barbearia e manicure; o restante fica em Salão de cabelo ou Studio de
 * beleza (estética), conforme a atividade registrada. Quando a Receita publica um mês novo, repete. Só adiciona à lista.
 */
import { getSitesStatus } from "./siteImport";
import { Readable } from "node:stream";
import { createInflateRaw } from "node:zlib";
import { container } from "tsyringe";
import { getModuleLogger } from "@/shared/utils/logger";
import { ImportLeadsUseCase } from "../useCases/ImportLeadsUseCase";
import { categoryOf, type FoundContact } from "./contactFinder";
import { MemoryPause, memoryPause } from "./finderMemory";
import { normalizeLeadPhone } from "./outreachText";

const logger = getModuleLogger("outreach:receita");

// Compartilhamentos públicos da Receita. O endereço muda de tempos em tempos:
// o novo pode ser colado no painel, sem mexer no código.
const HOST = "https://arquivos.receitafederal.gov.br/public.php/dav/files";
const ROOTS = [`${HOST}/YggdBLfdninEJX9`, `${HOST}/gn672Ad4CF8N6TK/Dados/Cadastros/CNPJ`];
// Chave nova: relê desde o primeiro arquivo, agora guardando os dois celulares.
const STATE_ID = "receita3";
const LINK_ID = "receita-link";
// Trava dos salões genéricos, para a lista não encher o banco do sistema.
const MAX_WAITING = 100_000;
const FILES = 10;
const PAUSE_MS = 10 * 60_000;
const RETRY_MS = 30 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
// A cada tantas linhas salva o que achou e anota onde parou.
const BATCH_LINES = 250_000;
// Quedas seguidas, sem salvar nada, antes de pular um arquivo.
const MAX_CRASHES = 3;

/**
 * Copia o texto. Um pedaço recortado da linha mantém na memória o bloco inteiro
 * de onde saiu, e o robô guarda milhares deles até salvar o lote.
 */
const copy = (text: string) => Buffer.from(text, "latin1").toString("latin1");

const table = async () => (await import("@/libs/prismaClient")).prisma.outreachSetting;

const auth = (url: string) => {
  const token = url.slice(HOST.length + 1).split("/")[0];
  return { Authorization: `Basic ${Buffer.from(`${token}:`).toString("base64")}`, "User-Agent": "AgendaJa-contact-finder/1.0" };
};

/** Aceita só links de compartilhamento do próprio servidor da Receita. */
export function rootFromLink(link: string): string | null {
  const match = /^https:\/\/arquivos\.receitafederal\.gov\.br\/(?:index\.php\/)?s\/([A-Za-z0-9]{8,32})\/?(?:\?(.*))?$/.exec(link.trim());
  if (!match) return null;
  const dir = new URLSearchParams(match[2] ?? "").get("dir")?.replace(/^\/+|\/+$/g, "").replace(/\/20\d\d-\d\d$/, "") ?? "";
  if (dir.includes("..")) return null;
  return `${HOST}/${match[1]}${dir ? `/${dir}` : ""}`;
}

export async function saveReceitaLink(link: string): Promise<void> {
  const settings = await table();
  await settings.upsert({ where: { id: LINK_ID }, create: { id: LINK_ID, data: { link } }, update: { data: { link } } });
  // Tenta de novo logo, sem esperar o intervalo.
  const row = await settings.findUnique({ where: { id: STATE_ID } });
  const data = { ...(row?.data as object | undefined), lastRunAt: 0 };
  await settings.upsert({ where: { id: STATE_ID }, create: { id: STATE_ID, data }, update: { data } });
}

interface State {
  month?: string;
  next?: number;
  line?: number;
  lastRunAt?: number;
  added?: number;
  error?: string | null;
  /** Leituras iniciadas que terminaram em queda do serviço. */
  crashes?: number;
}

/** O que o painel mostra. */
export async function getFinderStatus() {
  const settings = await table();
  const [receita, map, link, open] = await Promise.all([STATE_ID, "finder3", LINK_ID, "overture3"].map((id) => settings.findUnique({ where: { id } })));
  const state = (receita?.data ?? {}) as State;
  const osm = (map?.data ?? {}) as { next?: number; lastRunAt?: number };
  const overture = (open?.data ?? {}) as { release?: string; file?: number; files?: number; added?: number; lastRunAt?: number; error?: string | null };
  return {
    receita: {
      month: state.month ?? null,
      filesDone: state.next ?? 0,
      files: FILES,
      linesRead: state.line ?? 0,
      added: state.added ?? 0,
      lastRunAt: state.lastRunAt || null,
      error: state.error ?? null,
    },
    overture: {
      release: overture.release ?? null,
      filesDone: overture.file ?? 0,
      files: overture.files ?? 0,
      added: overture.added ?? 0,
      lastRunAt: overture.lastRunAt ?? null,
      error: overture.error ?? null,
    },
    map: { statesDone: osm.next ?? 0, lastRunAt: osm.lastRunAt ?? null },
    sites: await getSitesStatus(),
    link: (link?.data as { link?: string } | undefined)?.link ?? null,
  };
}

/** Pasta AAAA-MM mais recente publicada. */
export async function latestMonth(extraRoot?: string | null): Promise<{ month: string; url: string }> {
  let failure = "";
  for (const root of extraRoot ? [extraRoot, ...ROOTS] : ROOTS) {
    try {
      const response = await fetch(`${root}/`, { method: "PROPFIND", headers: { ...auth(root), Depth: "1" }, signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`resposta ${response.status}`);
      const months = [...(await response.text()).matchAll(/\/(20\d\d-(?:0[1-9]|1[0-2]))\//g)].map((m) => m[1]).sort();
      const month = months.at(-1);
      if (!month) throw new Error("nenhuma pasta de mês encontrada");
      return { month, url: `${root}/${month}` };
    } catch (error) {
      failure = (error as Error).message;
    }
  }
  throw new Error(`Base da Receita indisponível (${failure}). Se o endereço mudou, cole o novo link no painel, em Contatos.`);
}

/** Descompacta, em fluxo, um zip com um único arquivo dentro. */
export async function* unzipSingle(source: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
  async function* body() {
    let head = Buffer.alloc(0);
    let started = false;
    for await (const chunk of source) {
      if (started) {
        yield chunk;
        continue;
      }
      head = Buffer.concat([head, chunk]);
      if (head.length < 30) continue;
      if (head.readUInt32LE(0) !== 0x04034b50 || head.readUInt16LE(8) !== 8) throw new Error("Arquivo da Receita não é um zip esperado");
      const offset = 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      if (head.length < offset) continue;
      started = true;
      yield head.subarray(offset);
    }
  }
  const inflate = createInflateRaw();
  const input = Readable.from(body());
  input.on("error", (error) => inflate.destroy(error));
  yield* input.pipe(inflate) as AsyncIterable<Buffer>;
}

const GENERIC = ["cat-hairsalon", "cat-beautystudio"] as const;

export type ReceitaContact = Omit<FoundContact, "category"> & {
  category: FoundContact["category"] | (typeof GENERIC)[number];
  company: string;
};

/** Uma linha do arquivo de estabelecimentos (colunas no layout oficial). */
export function parseLine(line: string): ReceitaContact[] {
  // Descarta cedo: só beleza (CNAE 9602-5) interessa, entre dezenas de milhões de linhas.
  if (!line.includes("960250")) return [];
  const col = line.trim().slice(1, -1).split('";"');
  if (col[5] !== "02" || !`${col[11]},${col[12]}`.includes("960250")) return [];
  const name = copy(col[4]?.trim().slice(0, 160) ?? "");
  const activity = col[11]?.startsWith("960250") ? col[11] : `${col[12]}`.split(",").find((c) => c.startsWith("960250"));
  const category = categoryOf({ name }) ?? (activity === "9602502" ? "cat-beautystudio" : "cat-hairsalon");
  const found: ReceitaContact[] = [];
  for (const [ddd, number] of [[col[21], col[22]], [col[23], col[24]]]) {
    let digits = (number ?? "").replace(/\D/g, "");
    // Cadastros antigos têm o celular sem o 9 da frente.
    if (digits.length === 8 && /^[6-9]/.test(digits)) digits = `9${digits}`;
    if (digits.length !== 9) continue;
    const phone = normalizeLeadPhone(`${ddd}${digits}`);
    if (phone?.length === 13 && !found.some((f) => f.phone === phone)) found.push({ phone, category, name: name || null, company: copy(col[0]) });
  }
  return found;
}

/**
 * Lê o arquivo entregando os contatos em lotes. `skip` pula, sem analisar, as
 * linhas já salvas antes de uma queda.
 */
export async function readContacts(
  zip: AsyncIterable<Uint8Array>,
  onBatch: (contacts: ReceitaContact[], linesRead: number) => Promise<void>,
  skip = 0,
  batchLines = BATCH_LINES
): Promise<void> {
  const found = new Map<string, ReceitaContact & { second?: string; shared?: boolean }>();
  let rest = "";
  let read = 0;
  let saved = skip;
  const add = (line: string) => {
    if (++read <= skip) return;
    for (const contact of parseLine(line)) {
      const known = found.get(contact.phone);
      // Guarda só o necessário: um arquivo tem muitos contatos e a memória é curta.
      if (!known) found.set(contact.phone, contact);
      else if (contact.company !== known.company) {
        if (known.second && known.second !== contact.company) known.shared = true;
        known.second = contact.company;
      }
    }
  };
  const flush = async () => {
    // O mesmo telefone em 3 ou mais empresas costuma ser de contador, não do salão.
    await onBatch([...found.values()].filter((c) => !c.shared), read);
    found.clear();
    saved = read;
  };
  for await (const chunk of unzipSingle(zip)) {
    const lines = (rest + chunk.toString("latin1")).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      add(line);
      if (read - saved >= batchLines) await flush();
    }
  }
  if (rest) add(rest);
  await flush();
}

export async function saveContacts(contacts: Omit<ReceitaContact, "company">[], source = "Receita Federal"): Promise<number> {
  const importer = container.resolve(ImportLeadsUseCase);
  const { prisma } = await import("@/libs/prismaClient");
  let added = 0;
  for (const category of ["global", "cat-nailstudio", ...GENERIC] as const) {
    const leads = contacts.filter((c) => c.category === category).map(({ phone, name, signals }) => ({ phone, name, ...(signals ? { signals } : {}) }));
    // Em lotes, para não montar tudo na memória de uma vez.
    for (let i = 0; i < leads.length; i += 5_000) {
      if (category === "cat-hairsalon" || category === "cat-beautystudio") {
        const waiting = await prisma.outreachLead.count({ where: { status: "NEW", category: { in: [...GENERIC] } } });
        if (waiting >= MAX_WAITING) break;
      }
      added += (await importer.execute({ category, leads: leads.slice(i, i + 5_000), source })).imported;
    }
  }
  return added;
}

let running = false;

export async function importReceitaStep(now = Date.now()): Promise<void> {
  if (running) return;
  running = true;
  try {
    const settings = await table();
    let state = ((await settings.findUnique({ where: { id: STATE_ID } }))?.data ?? {}) as State;
    const wait = state.error ? RETRY_MS : (state.next ?? 0) >= FILES ? DAY_MS : PAUSE_MS;
    if (now - (state.lastRunAt ?? 0) < wait) return;
    const save = async (changes: State) => {
      state = { ...state, ...changes };
      const data = { ...state };
      await settings.upsert({ where: { id: STATE_ID }, create: { id: STATE_ID, data }, update: { data } });
    };
    await save({ lastRunAt: now });

    try {
      const link = ((await settings.findUnique({ where: { id: LINK_ID } }))?.data as { link?: string } | undefined)?.link;
      const { month, url } = await latestMonth(link ? rootFromLink(link) : null);
      if (month !== state.month) await save({ month, next: 0, line: 0, crashes: 0 });
      const index = state.next ?? 0;
      if (index >= FILES) return await save({ error: null });
      const pause = memoryPause();
      if (pause) throw new MemoryPause(pause);
      // Se o serviço vive caindo no mesmo arquivo, segue para o próximo em vez de travar.
      if ((state.crashes ?? 0) >= MAX_CRASHES) {
        return await save({ next: index + 1, line: 0, crashes: 0, error: `Arquivo ${index} pulado: o serviço caiu ${MAX_CRASHES} vezes ao ler` });
      }
      await save({ crashes: (state.crashes ?? 0) + 1 });

      logger.info({ month, file: index, fromLine: state.line ?? 0 }, "Lendo arquivo da Receita");
      const file = `${url}/Estabelecimentos${index}.zip`;
      const response = await fetch(file, { headers: auth(file), signal: AbortSignal.timeout(3 * 60 * 60_000) });
      if (!response.ok || !response.body) throw new Error(`Receita respondeu ${response.status} no arquivo ${index}`);

      await readContacts(
        response.body as unknown as AsyncIterable<Uint8Array>,
        async (contacts, linesRead) => {
          const added = await saveContacts(contacts);
          await save({ line: linesRead, added: (state.added ?? 0) + added, error: null, crashes: 0 });
          // Só pausa depois de salvar: cada tentativa avança pelo menos um lote.
          const full = memoryPause();
          if (full) throw new MemoryPause(full);
        },
        state.line ?? 0
      );
      await save({ next: index + 1, line: 0, crashes: 0 });
      logger.info({ month, file: index, added: state.added }, "Arquivo da Receita concluído");
    } catch (error) {
      // Erro tratado não é queda do serviço.
      await save({ error: (error as Error).message.slice(0, 300), crashes: 0 });
      // Pausa por memória é proteção, não falha: fica no quadro do painel.
      if (error instanceof MemoryPause) return logger.warn(error.message);
      throw error;
    }
  } finally {
    running = false;
  }
}
