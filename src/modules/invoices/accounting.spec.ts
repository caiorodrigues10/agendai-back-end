import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaxInvoiceStatus } from "@prisma/client";
import { ACCOUNTING_LIMITS, accountingZip, accountingZipFileName } from "./accounting";
import type { InvoiceUseCases } from "./invoiceUseCases";
import { AppError } from "@/shared/errors/AppError";

const { mockFindMany, mockCount } = vi.hoisted(() => ({
  mockFindMany: vi.fn(),
  mockCount: vi.fn(),
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: { taxInvoice: { findMany: mockFindMany, count: mockCount } },
}));

interface TestInvoice {
  id: string;
  barbershopId: string;
  number: string | null;
  status: TaxInvoiceStatus;
  recipientName: string;
  recipientDoc: string | null;
  description: string;
  serviceValue: number;
  issValue: number;
  protocol: string | null;
  issuedAt: Date | null;
  canceledAt: Date | null;
  cancelReason: string | null;
  createdAt: Date;
}

interface DateRange {
  gte?: Date;
  lt?: Date;
}

interface WhereBranch {
  issuedAt?: DateRange | null;
  canceledAt?: DateRange;
  createdAt?: DateRange;
}

interface WhereArg {
  barbershopId?: string;
  OR?: WhereBranch[];
}

interface FindManyArgs {
  where: WhereArg;
  skip?: number;
  take?: number;
}

function inRange(value: Date | null, range?: DateRange): boolean {
  if (!value || !range) return false;
  if (range.gte && value.getTime() < range.gte.getTime()) return false;
  if (range.lt && value.getTime() >= range.lt.getTime()) return false;
  return true;
}

function matchesWhere(invoice: TestInvoice, where: WhereArg): boolean {
  if (where.barbershopId && invoice.barbershopId !== where.barbershopId) return false;
  if (!where.OR) return true;
  return where.OR.some((branch) => {
    if (branch.issuedAt === null) {
      return invoice.issuedAt === null && inRange(invoice.createdAt, branch.createdAt);
    }
    if (branch.issuedAt) return inRange(invoice.issuedAt, branch.issuedAt);
    if (branch.canceledAt) return inRange(invoice.canceledAt, branch.canceledAt);
    return false;
  });
}

/** Novembro de 2026 (mês padrão dos testes), horário UTC. */
const nov = (day: number, hourUtc = 15): Date => new Date(Date.UTC(2026, 10, day, hourUtc));

function makeInvoice(over: Partial<TestInvoice> = {}): TestInvoice {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    barbershopId: "shop1",
    number: "000001",
    status: "AUTHORIZED",
    recipientName: "Cliente",
    recipientDoc: "12345678901",
    description: "Corte",
    serviceValue: 100,
    issValue: 5,
    protocol: "PROT-1",
    issuedAt: nov(10),
    canceledAt: null,
    cancelReason: null,
    createdAt: nov(10, 14),
    ...over,
  };
}

type GetXmlImpl = (shopId: string, id: string, type?: string) => Promise<string>;

function makeUseCases(impl?: GetXmlImpl) {
  const getXml = vi.fn<GetXmlImpl>(
    impl ??
      (async (_shopId: string, id: string, type?: string) =>
        type === "cancel"
          ? `<cancelamento id="${id}"/>`
          : `<?xml version="1.0"?><nfse id="${id}"/>`)
  );
  return { useCases: { getXml } as unknown as InvoiceUseCases, getXml };
}

async function readAll(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream as unknown as AsyncIterable<Buffer | string>) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function readZip(stream: NodeJS.ReadableStream): Promise<JSZip> {
  const buffer = await readAll(stream);
  expect(buffer.subarray(0, 2).toString("latin1")).toBe("PK");
  return JSZip.loadAsync(buffer);
}

function entryNames(zip: JSZip): string[] {
  return Object.keys(zip.files)
    .filter((name) => !zip.files[name].dir)
    .sort();
}

async function readText(zip: JSZip, name: string): Promise<string> {
  const file = zip.file(name);
  expect(file, `entrada ${name} ausente`).not.toBeNull();
  const bytes = await file!.async("uint8array");
  return Buffer.from(bytes).toString("utf8");
}

describe("accountingZip", () => {
  let dataset: TestInvoice[];

  beforeEach(() => {
    dataset = [];
    mockCount.mockImplementation(
      async (args: { where: WhereArg }) => dataset.filter((i) => matchesWhere(i, args.where)).length
    );
    mockFindMany.mockImplementation(async (args: FindManyArgs) => {
      const list = dataset.filter((i) => matchesWhere(i, args.where));
      const skip = args.skip ?? 0;
      return args.take ? list.slice(skip, skip + args.take) : list.slice(skip);
    });
  });

  it("rejeita mês inválido e estabelecimento vazio antes de consultar o banco", async () => {
    const { useCases } = makeUseCases();
    for (const bad of ["2026-13", "2026-00", "2026-1", "26-01", "2026/01", "", "abcd-ef"]) {
      await expect(accountingZip("shop1", bad, useCases)).rejects.toMatchObject({
        statusCode: 400,
      });
      expect(() => accountingZipFileName(bad)).toThrow(AppError);
    }
    await expect(accountingZip("  ", "2026-11", useCases)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(mockCount).not.toHaveBeenCalled();
    expect(mockFindMany).not.toHaveBeenCalled();
    expect(accountingZipFileName("2026-11")).toBe("contabil-2026-11.zip");
  });

  it("barra o mês acima do limite de notas antes de abrir o stream", async () => {
    const { useCases } = makeUseCases();
    mockCount.mockResolvedValue(ACCOUNTING_LIMITS.maxInvoices + 1);
    await expect(accountingZip("shop1", "2026-11", useCases)).rejects.toMatchObject({
      statusCode: 413,
    });
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("gera ZIP com CSVs e XMLs do mês, filtrado por salão e período em Brasília", async () => {
    const auth1 = makeInvoice({
      id: "11111111-1111-4111-8111-111111111111",
      number: "000123",
      recipientName: "=2+5+HACK",
      description: 'Corte; "social"',
      serviceValue: 1234.56,
      issValue: 61.73,
      protocol: "PROT1",
    });
    const auth2 = makeInvoice({
      id: "22222222-2222-4222-8222-222222222222",
      number: "000124",
      recipientName: "Bruno",
      recipientDoc: null,
      description: "Barba",
      serviceValue: 100,
      issValue: 5,
      issuedAt: nov(20),
      createdAt: nov(20, 14),
    });
    const cancel1 = makeInvoice({
      id: "33333333-3333-4333-8333-333333333333",
      number: "000125",
      status: "CANCELED",
      serviceValue: 200,
      issValue: 10,
      issuedAt: nov(5),
      createdAt: nov(5, 14),
      canceledAt: nov(6, 18),
      cancelReason: "Pedido do cliente",
    });
    const rejected = makeInvoice({
      id: "44444444-4444-4444-8444-444444444444",
      number: "000126",
      status: "REJECTED",
      serviceValue: 50,
      issValue: 0,
      issuedAt: null,
      createdAt: nov(15, 14),
    });
    const processing = makeInvoice({
      id: "55555555-5555-4555-8555-555555555555",
      number: "000127",
      status: "PROCESSING",
      serviceValue: 75,
      issValue: 3.75,
      issuedAt: null,
      createdAt: nov(16, 14),
    });
    const otherShop = makeInvoice({
      id: "66666666-6666-4666-8666-666666666666",
      barbershopId: "other-shop",
      number: "000999",
      recipientName: "Loja Alheia",
    });
    const october = makeInvoice({
      id: "77777777-7777-4777-8777-777777777777",
      number: "000998",
      recipientName: "Fora Do Mes",
      issuedAt: new Date(Date.UTC(2026, 9, 15, 15)),
      createdAt: new Date(Date.UTC(2026, 9, 15, 14)),
    });
    dataset = [auth1, auth2, cancel1, rejected, processing, otherShop, october];

    const { useCases, getXml } = makeUseCases();
    const zip = await readZip(await accountingZip("shop1", "2026-11", useCases));

    const where = mockFindMany.mock.calls[0][0].where as WhereArg;
    expect(where.barbershopId).toBe("shop1");
    expect(where.OR).toHaveLength(3);
    expect(where.OR?.[0].issuedAt?.gte?.toISOString()).toBe("2026-11-01T03:00:00.000Z");
    expect(where.OR?.[0].issuedAt?.lt?.toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(where.OR?.[2].issuedAt).toBeNull();

    expect(entryNames(zip)).toEqual(
      [
        "notas-2026-11.csv",
        "resumo-2026-11.csv",
        "xml/000123.xml",
        "xml/000124.xml",
        "xml/000125.xml",
        "xml/000125-cancelamento.xml",
      ].sort()
    );
    expect(await readText(zip, "xml/000123.xml")).toContain(auth1.id);
    expect(await readText(zip, "xml/000125-cancelamento.xml")).toContain(cancel1.id);

    const notas = await readText(zip, "notas-2026-11.csv");
    expect(notas.startsWith("\uFEFF")).toBe(true);
    expect(notas).toContain("'=2+5+HACK");
    expect(notas).toContain('"Corte; ""social"""');
    expect(notas).toContain("1.234,56");
    expect(notas).toContain("61,73");
    expect(notas).toContain("Autorizada");
    expect(notas).toContain("Cancelada");
    expect(notas).not.toContain("Loja Alheia");
    expect(notas).not.toContain("Fora Do Mes");
    const rejectedLine = notas.split("\r\n").find((l) => l.includes("000126"));
    expect(rejectedLine).toContain(";Não;Não;");

    const resumo = await readText(zip, "resumo-2026-11.csv");
    expect(resumo).toContain("Total;5;1.659,56;80,48");
    expect(resumo).toContain("Arquivos XML incluídos;4;;");
    expect(resumo).toContain("Falhas de XML de emissão;0;;");

    expect(getXml).toHaveBeenCalledWith("shop1", auth1.id);
    expect(getXml).toHaveBeenCalledWith("shop1", cancel1.id, "cancel");
    const calledIds = getXml.mock.calls.map((c) => c[1]);
    expect(calledIds).not.toContain(rejected.id);
    expect(calledIds).not.toContain(processing.id);
    expect(calledIds).not.toContain(otherShop.id);
  });

  it("registra falha quando o XML de emissão está indisponível, sem derrubar o ZIP", async () => {
    const auth = makeInvoice({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      number: "000200",
      issuedAt: nov(5),
      createdAt: nov(5, 14),
    });
    const canceled = makeInvoice({
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      number: "000201",
      status: "CANCELED",
      issuedAt: nov(5),
      createdAt: nov(5, 14),
      canceledAt: nov(6, 18),
      cancelReason: "Erro de emissao",
    });
    dataset = [auth, canceled];

    const { useCases } = makeUseCases(async () => {
      throw new AppError("XML indisponível para esta nota.", 404);
    });
    const zip = await readZip(await accountingZip("shop1", "2026-11", useCases));

    expect(entryNames(zip)).toEqual(
      ["falhas-xml-2026-11.csv", "notas-2026-11.csv", "resumo-2026-11.csv"].sort()
    );
    const falhas = await readText(zip, "falhas-xml-2026-11.csv");
    expect(falhas).toContain("XML indisponível");
    expect(falhas.split("\r\n").filter(Boolean)).toHaveLength(3);

    const resumo = await readText(zip, "resumo-2026-11.csv");
    expect(resumo).toContain("Falhas de XML de emissão;2;;");

    const notas = await readText(zip, "notas-2026-11.csv");
    const line = notas.split("\r\n").find((l) => l.includes("000200"));
    expect(line).toContain(";Não;Não;");
  });

  it("não inclui XML acima do limite de tamanho e anota a falha", async () => {
    dataset = [
      makeInvoice({
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        number: "000300",
        issuedAt: nov(5),
        createdAt: nov(5, 14),
      }),
    ];
    const { useCases } = makeUseCases(async () => "x".repeat(ACCOUNTING_LIMITS.maxXmlBytes + 1));
    const zip = await readZip(await accountingZip("shop1", "2026-11", useCases));

    expect(entryNames(zip)).toEqual(
      ["falhas-xml-2026-11.csv", "notas-2026-11.csv", "resumo-2026-11.csv"].sort()
    );
    expect(await readText(zip, "falhas-xml-2026-11.csv")).toContain("excede o limite de tamanho");
  });

  it("sanitiza número da nota e desambigua nomes repetidos de XML", async () => {
    const first = makeInvoice({
      id: "aaaaaaaa-0000-4000-8000-000000000001",
      number: "NF/2026 001",
      issuedAt: nov(3),
      createdAt: nov(3, 14),
    });
    const second = makeInvoice({
      id: "bbbbbbbb-0000-4000-8000-000000000002",
      number: "NF/2026 001",
      issuedAt: nov(4),
      createdAt: nov(4, 14),
    });
    const evil = makeInvoice({
      id: "cccccccc-0000-4000-8000-000000000003",
      number: "../../evil",
      issuedAt: nov(5),
      createdAt: nov(5, 14),
    });
    dataset = [first, second, evil];

    const { useCases } = makeUseCases();
    const zip = await readZip(await accountingZip("shop1", "2026-11", useCases));
    const names = entryNames(zip);
    for (const name of names.filter((n) => n.startsWith("xml/"))) {
      const base = name.slice("xml/".length);
      expect(base).not.toContain("/");
      expect(base.startsWith("..")).toBe(false);
      expect(base.startsWith(".")).toBe(false);
    }
    expect(await readText(zip, "xml/NF-2026-001.xml")).toContain(first.id);
    expect(await readText(zip, "xml/NF-2026-001-bbbbbbbb.xml")).toContain(second.id);
    expect(await readText(zip, "xml/evil.xml")).toContain(evil.id);
  });

  it("mês sem notas gera ZIP válido só com os CSVs", async () => {
    dataset = [];
    const { useCases, getXml } = makeUseCases();
    const zip = await readZip(await accountingZip("shop1", "2026-11", useCases));

    expect(entryNames(zip)).toEqual(["notas-2026-11.csv", "resumo-2026-11.csv"].sort());
    const notas = await readText(zip, "notas-2026-11.csv");
    expect(notas.split("\r\n").filter(Boolean)).toHaveLength(1);
    const resumo = await readText(zip, "resumo-2026-11.csv");
    expect(resumo).toContain("Total;0;0,00;0,00");
    expect(getXml).not.toHaveBeenCalled();
  });

  it("erro de leitura no meio da geração encerra o stream com erro", async () => {
    dataset = [makeInvoice({ issuedAt: nov(5), createdAt: nov(5, 14) })];
    mockFindMany.mockRejectedValue(new Error("boom"));
    const { useCases } = makeUseCases();
    const stream = await accountingZip("shop1", "2026-11", useCases);
    await expect(readAll(stream)).rejects.toThrow("boom");
  });
});
