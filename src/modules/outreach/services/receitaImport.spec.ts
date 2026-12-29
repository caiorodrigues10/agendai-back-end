import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { deflateRawSync } from "node:zlib";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { importReceitaStep, parseLine, readContacts, rootFromLink, type ReceitaContact } from "./receitaImport";

async function all(source: AsyncIterable<Uint8Array>, skip = 0, batch = 1000) {
  const found: ReceitaContact[] = [];
  await readContacts(source, async (contacts) => { found.push(...contacts); }, skip, batch);
  return found;
}

const table = vi.hoisted(() => ({ row: null as null | { data: unknown }, waiting: 0 }));
vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    outreachLead: { count: async () => table.waiting },
    outreachSetting: {
      findUnique: async () => table.row,
      upsert: async ({ create }: { create: { data: unknown } }) => { table.row = { data: create.data }; },
    },
  },
}));
afterEach(() => vi.restoreAllMocks());

function line(company: string, name: string, phone: string, status = "02", cnae = "9602501") {
  const col = Array<string>(30).fill("");
  Object.assign(col, { 0: company, 4: name, 5: status, 11: cnae, 21: "11", 22: phone });
  return `"${col.join('";"')}"`;
}

// Zip mínimo: cabeçalho local, conteúdo comprimido e sobra depois (como o índice do zip).
function zip(text: string) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(8, 8);
  header.writeUInt16LE(1, 26);
  return Buffer.concat([header, Buffer.from("a"), deflateRawSync(Buffer.from(text, "latin1")), Buffer.from("PK-indice")]);
}
async function* pieces(buffer: Buffer) {
  for (let i = 0; i < buffer.length; i += 7) yield buffer.subarray(i, i + 7);
}

describe("base da Receita", () => {
  it("aceita só ativas, com celular e do ramo", () => {
    expect(parseLine(line("1", "BARBEARIA SÃO JOÃO", "88887777"))[0]).toMatchObject({ phone: "5511988887777", category: "global" });
    expect(parseLine(line("2", "ANA NAILS DESIGNER", "977776666"))[0]?.category).toBe("cat-nailstudio");
    expect(parseLine(line("3", "BARBEARIA FECHADA", "988887777", "08"))).toEqual([]);
    expect(parseLine(line("4", "BARBEARIA FIXA", "33334444"))).toEqual([]);
    expect(parseLine(line("5", "SALAO DA ANA", "988887777"))[0]?.category).toBe("cat-hairsalon");
    expect(parseLine(line("7", "", "988887777", "02", "9602502"))[0]).toMatchObject({ category: "cat-beautystudio", name: null });
    expect(parseLine(line("6", "BARBEARIA", "988887777", "02", "4781400"))).toEqual([]);
  });

  it("lê o zip em pedaços e descarta telefone de contador", async () => {
    const text = [line("1", "BARBEARIA A", "911111111"), ...["2", "3", "4"].map((c) => line(c, "BARBEARIA B", "922222222"))].join("\n");
    expect((await all(pieces(zip(text)))).map((c) => c.phone)).toEqual(["5511911111111"]);
  });

  it("lê um zip de verdade, no formato ZIP64", async () => {
    const script = "import io,sys,zipfile\nb=io.BytesIO()\nz=zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED)\nwith z.open('K3241.ESTABELE','w',force_zip64=True) as f: f.write(sys.stdin.buffer.read())\nz.close()\nsys.stdout.buffer.write(b.getvalue())";
    const file = execFileSync("python3", ["-c", script], { input: Buffer.from(line("1", "BARBEARIA Z", "933333333"), "latin1") });
    expect(await all(pieces(file))).toHaveLength(1);
  });

  it("retoma da linha em que parou", async () => {
    const text = [1, 2, 3].map((n) => line(`${n}`, "BARBEARIA", `9${n}${n}${n}${n}${n}${n}${n}${n}`)).join("\n");
    const marks: number[] = [];
    await readContacts(pieces(zip(text)), async (_c, read) => { marks.push(read); }, 0, 1);
    expect(marks).toEqual([1, 2, 3]);
    expect(await all(pieces(zip(text)), 2)).toHaveLength(1);
  });

  it("aceita só link da própria Receita", () => {
    expect(rootFromLink("https://arquivos.receitafederal.gov.br/index.php/s/AbCdEf123456?dir=/Dados/Cadastros/CNPJ/2026-12"))
      .toBe("https://arquivos.receitafederal.gov.br/public.php/dav/files/AbCdEf123456/Dados/Cadastros/CNPJ");
    expect(rootFromLink("https://exemplo.com/s/AbCdEf123456")).toBeNull();
  });

  it("salva o arquivo do mês e avança para o próximo", async () => {
    const execute = vi.fn(async () => ({ imported: 1 }));
    vi.spyOn(container, "resolve").mockReturnValue({ execute } as never);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) =>
      init?.method === "PROPFIND"
        ? new Response("<d:href>/x/2026-11/</d:href><d:href>/x/2026-12/</d:href>", { status: 207 })
        : new Response(new Uint8Array(zip(line("1", "BARBEARIA X", "988887777")))));
    await importReceitaStep(1_800_000_000_000);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ category: "global", source: "Receita Federal" }));
    expect(table.row?.data).toMatchObject({ month: "2026-12", next: 1 });
  });

  it("para de somar salões genéricos quando a lista já está cheia", async () => {
    table.row = null;
    table.waiting = 100_000;
    const execute = vi.fn(async () => ({ imported: 1 }));
    vi.spyOn(container, "resolve").mockReturnValue({ execute } as never);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) =>
      init?.method === "PROPFIND"
        ? new Response("<d:href>/x/2026-12/</d:href>", { status: 207 })
        : new Response(new Uint8Array(zip([line("1", "SALAO DA ANA", "988887777"), line("2", "BARBEARIA X", "977776666")].join("\n")))));
    await importReceitaStep(1_800_000_000_000);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ category: "global" }));
  });

  const month = () =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) =>
      init?.method === "PROPFIND"
        ? new Response("<d:href>/x/2026-12/</d:href>", { status: 207 })
        : new Response(new Uint8Array(zip(line("1", "BARBEARIA X", "988887777")))));

  it("pausa sem baixar quando falta memória", async () => {
    table.row = null;
    vi.stubEnv("OUTREACH_FINDER_MAX_MB", "1");
    const fetch = month();
    await importReceitaStep(1_800_000_000_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((table.row as { data: unknown } | null)?.data).toMatchObject({ error: expect.stringContaining("pausado por memória") });
    vi.unstubAllEnvs();
  });

  it("pula o arquivo que derrubou o serviço 3 vezes", async () => {
    table.row = { data: { month: "2026-12", next: 2, line: 500, crashes: 3 } };
    month();
    await importReceitaStep(1_800_000_000_000);
    expect(table.row?.data).toMatchObject({ next: 3, line: 0, crashes: 0 });
  });
});
