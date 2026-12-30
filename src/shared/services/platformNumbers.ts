/**
 * Vários números para o assistente. O principal é EVOLUTION_INSTANCE_NAME; os
 * extras se chamam <principal>-bot2, -bot3... Cada dono continua no número em que
 * falou por último.
 */
import { createHash } from "node:crypto";

const db = async () => (await import("@/libs/prismaClient")).prisma.outreachSetting;
const base = () => process.env.EVOLUTION_INSTANCE_NAME?.trim() || null;

export function isExtraPlatformInstance(name: string): boolean {
  const main = base();
  return Boolean(main) && name.startsWith(`${main}-bot`) && /^\d+$/.test(name.slice(main!.length + 4));
}

/** Sem o nono dígito: o WhatsApp entrega o mesmo celular com e sem ele. */
const phoneKey = (phone: string) => `bp:${phone.replace(/\D/g, "").replace(/^(55\d{2})9(\d{8})$/, "$1$2")}`;
const shopKey = (barbershopId: string) => `bs:${barbershopId.replace(/-/g, "").slice(0, 29)}`;

export async function listExtraNumbers(): Promise<string[]> {
  const rows = await (await db()).findMany({ where: { id: { startsWith: "bn:" } }, select: { id: true } });
  return rows
    .map((row) => Number(row.id.slice(3)))
    .sort((a, b) => a - b)
    .map((n) => `${base()}-bot${n}`);
}

export async function addExtraNumber(): Promise<string> {
  const used = await listExtraNumbers();
  let n = 2;
  while (used.includes(`${base()}-bot${n}`)) n++;
  await (await db()).create({ data: { id: `bn:${n}`, data: {} } });
  return `${base()}-bot${n}`;
}

/** Os donos e salões desse número voltam para o principal. */
export async function removeExtraNumber(name: string): Promise<void> {
  const table = await db();
  await table.deleteMany({ where: { id: `bn:${name.slice(name.lastIndexOf("-bot") + 4)}` } });
  await table.deleteMany({
    where: { OR: [{ id: { startsWith: "bp:" } }, { id: { startsWith: "bs:" } }], data: { path: ["instance"], equals: name } },
  });
}

async function save(id: string, instance: string): Promise<void> {
  const data = { instance };
  await (await db()).upsert({ where: { id }, create: { id, data }, update: { data } });
}

async function saved(id: string): Promise<string | null> {
  const row = await (await db()).findUnique({ where: { id } });
  return (row?.data as { instance?: string } | undefined)?.instance ?? null;
}

export async function rememberOwnerNumber(phone: string, instance: string | undefined): Promise<void> {
  if (instance && (instance === base() || isExtraPlatformInstance(instance))) await save(phoneKey(phone), instance);
}

/** Número extra que fala com este dono. Sem valor, o envio segue pelo principal. */
export async function instanceForPhone(phone: string): Promise<string | undefined> {
  // Sem número principal não há extras.
  if (!base()) return undefined;
  try {
    const name = await saved(phoneKey(phone));
    return name && isExtraPlatformInstance(name) ? name : undefined;
  } catch {
    return undefined;
  }
}

/** Número mostrado ao salão: o que ele já tem ou o conectado com menos salões. */
export async function instanceForShop(barbershopId: string, isOpen: (name: string) => Promise<boolean>): Promise<string | null> {
  const main = base();
  if (!main) return null;
  const connected: string[] = [];
  for (const name of [main, ...(await listExtraNumbers())]) if (await isOpen(name)) connected.push(name);
  const current = await saved(shopKey(barbershopId));
  if (current && connected.includes(current)) return current;
  if (!connected.length) return main;
  const table = await db();
  const load = await Promise.all(
    connected.map((name) => table.count({ where: { id: { startsWith: "bs:" }, data: { path: ["instance"], equals: name } } }))
  );
  const chosen = connected[load.indexOf(Math.min(...load))]!;
  await save(shopKey(barbershopId), chosen);
  return chosen;
}

/** Números extras conectados agora. Na dúvida, lista vazia: o envio fica no principal. */
export async function openExtraNumbers(isOpen: (name: string) => Promise<boolean>): Promise<string[]> {
  if (!base()) return [];
  try {
    const extras = await listExtraNumbers();
    const open = await Promise.all(extras.map((name) => isOpen(name).catch(() => false)));
    return extras.filter((_, index) => open[index]);
  } catch {
    return [];
  }
}

/** Divide os clientes entre os números; o mesmo telefone cai sempre no mesmo. */
export function pickNumberForClient(phone: string, numbers: string[]): string | undefined {
  if (!numbers.length) return undefined;
  return numbers[createHash("sha1").update(phoneKey(phone)).digest().readUInt32BE(0) % numbers.length];
}
