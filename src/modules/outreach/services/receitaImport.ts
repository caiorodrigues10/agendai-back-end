/**
 * Robô de contatos, segunda fonte: a base pública de CNPJ da Receita Federal.
 * Lê um dos 10 arquivos de estabelecimentos por vez, direto da internet (sem
 * gravar em disco), e salva os celulares de empresas de beleza ativas. O nome
 * separa barbearia e manicure; o restante fica em Salão de cabelo ou Studio de
 * beleza (estética), conforme a atividade registrada. Quando a Receita publica um mês novo, repete. Só adiciona à lista.
 */
import { Readable } from "node:stream";
import { createInflateRaw } from "node:zlib";
import { container } from "tsyringe";
import { getModuleLogger } from "@/shared/utils/logger";
import { ImportLeadsUseCase } from "../useCases/ImportLeadsUseCase";
import { categoryOf, type FoundContact } from "./contactFinder";
import { normalizeLeadPhone } from "./outreachText";

const logger = getModuleLogger("outreach:receita");

// Compartilhamentos públicos da Receita. O endereço já mudou antes, por isso há um reserva.
const HOST = "https://arquivos.receitafederal.gov.br/public.php/dav/files";
const ROOTS = [`${HOST}/YggdBLfdninEJX9`, `${HOST}/gn672Ad4CF8N6TK/Dados/Cadastros/CNPJ`];
// Chave nova: relê desde o primeiro arquivo com o filtro ampliado.
const STATE_ID = "receita2";
// Trava dos salões genéricos, para a lista não encher o banco do sistema.
const MAX_WAITING = 100_000;
const FILES = 10;
const PAUSE_MS = 30 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const auth = (url: string) => {
  const token = url.slice(HOST.length + 1).split("/")[0];
  return { Authorization: `Basic ${Buffer.from(`${token}:`).toString("base64")}`, "User-Agent": "AgendaJa-contact-finder/1.0" };
};

/** Pasta AAAA-MM mais recente publicada. */
export async function latestMonth(): Promise<{ month: string; url: string }> {
  let failure = "";
  for (const root of ROOTS) {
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
  throw new Error(`Base da Receita indisponível (${failure})`);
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
  const name = col[4]?.trim().slice(0, 160) ?? "";
  const activity = col[11]?.startsWith("960250") ? col[11] : `${col[12]}`.split(",").find((c) => c.startsWith("960250"));
  const category = categoryOf({ name }) ?? (activity === "9602502" ? "cat-beautystudio" : "cat-hairsalon");
  for (const [ddd, number] of [[col[21], col[22]], [col[23], col[24]]]) {
    let digits = (number ?? "").replace(/\D/g, "");
    // Cadastros antigos têm o celular sem o 9 da frente.
    if (digits.length === 8 && /^[6-9]/.test(digits)) digits = `9${digits}`;
    if (digits.length !== 9) continue;
    const phone = normalizeLeadPhone(`${ddd}${digits}`);
    if (phone?.length === 13) return [{ phone, category, name: name || null, company: col[0] }];
  }
  return [];
}

export async function readContacts(zip: AsyncIterable<Uint8Array>): Promise<ReceitaContact[]> {
  const found = new Map<string, ReceitaContact & { second?: string; shared?: boolean }>();
  let rest = "";
  const add = (line: string) => {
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
  for await (const chunk of unzipSingle(zip)) {
    const lines = (rest + chunk.toString("latin1")).split("\n");
    rest = lines.pop() ?? "";
    lines.forEach(add);
  }
  add(rest);
  // O mesmo telefone em 3 ou mais empresas costuma ser de contador, não do salão.
  return [...found.values()].filter((c) => !c.shared);
}

let running = false;

export async function importReceitaStep(now = Date.now()): Promise<void> {
  if (running) return;
  running = true;
  try {
    const table = (await import("@/libs/prismaClient")).prisma.outreachSetting;
    const row = await table.findUnique({ where: { id: STATE_ID } });
    let state = (row?.data ?? {}) as { month?: string; next?: number; lastRunAt?: number };
    const done = (state.next ?? 0) >= FILES;
    if (now - (state.lastRunAt ?? 0) < (done ? DAY_MS : PAUSE_MS)) return;
    const save = async (data: typeof state) => {
      state = data;
      await table.upsert({ where: { id: STATE_ID }, create: { id: STATE_ID, data }, update: { data } });
    };
    await save({ ...state, lastRunAt: now });

    const { month, url } = await latestMonth();
    if (month !== state.month) await save({ month, next: 0, lastRunAt: now });
    const index = state.next ?? 0;
    if (index >= FILES) return;

    logger.info({ month, file: index }, "Lendo arquivo da Receita");
    const file = `${url}/Estabelecimentos${index}.zip`;
    const response = await fetch(file, { headers: auth(file), signal: AbortSignal.timeout(3 * 60 * 60_000) });
    if (!response.ok || !response.body) throw new Error(`Receita respondeu ${response.status} no arquivo ${index}`);
    const contacts = await readContacts(response.body as unknown as AsyncIterable<Uint8Array>);

    const importer = container.resolve(ImportLeadsUseCase);
    const { prisma } = await import("@/libs/prismaClient");
    let added = 0;
    for (const category of ["global", "cat-nailstudio", ...GENERIC] as const) {
      const leads = contacts.filter((c) => c.category === category).map(({ phone, name }) => ({ phone, name }));
      // Em lotes, para não montar tudo na memória de uma vez.
      for (let i = 0; i < leads.length; i += 5_000) {
        if (category === "cat-hairsalon" || category === "cat-beautystudio") {
          const waiting = await prisma.outreachLead.count({ where: { status: "NEW", category: { in: [...GENERIC] } } });
          if (waiting >= MAX_WAITING) break;
        }
        added += (await importer.execute({ category, leads: leads.slice(i, i + 5_000), source: "Receita Federal" })).imported;
      }
    }
    // Só avança depois de salvar: se cair no meio, o mesmo arquivo é lido de novo.
    await save({ month, next: index + 1, lastRunAt: now });
    logger.info({ month, file: index, found: contacts.length, added }, "Arquivo da Receita concluído");
  } finally {
    running = false;
  }
}
