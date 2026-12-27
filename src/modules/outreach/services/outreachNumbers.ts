/**
 * Número próprio por categoria. Categoria sem número próprio continua no número principal,
 * com a regra de sempre (só a categoria ativa envia).
 */
import { getOutreachConfig } from "./outreachConfig";

const db = async () => (await import("@/libs/prismaClient")).prisma;
export const NUMBER_PREFIX = "number:";

/** Recorte de contatos, campanhas e cota: uma categoria, ou tudo menos as que têm número próprio. */
export type OutreachScope = { category: string } | { excludeCategories: string[] };

export async function listOwnNumbers(): Promise<string[]> {
  if (process.env.VITEST) return [];
  const rows = await (await db()).outreachSetting.findMany({
    where: { id: { startsWith: NUMBER_PREFIX } },
    select: { id: true },
  });
  return rows.map((row) => row.id.slice(NUMBER_PREFIX.length));
}

export async function hasOwnNumber(category?: string): Promise<boolean> {
  if (!category || category === "global") return false;
  return (await listOwnNumbers()).includes(category);
}

/** Instância Evolution que atende a categoria. */
export async function instanceNameFor(category?: string): Promise<string | null> {
  const base = getOutreachConfig().instanceName;
  if (!base) return null;
  return (await hasOwnNumber(category)) ? `${base}-${category}` : base;
}

export async function isOutreachInstance(name: string): Promise<boolean> {
  const base = getOutreachConfig().instanceName;
  if (!base) return false;
  if (name === base) return true;
  return name.startsWith(`${base}-`) && hasOwnNumber(name.slice(base.length + 1));
}

export async function sendScope(category: string): Promise<OutreachScope> {
  return (await hasOwnNumber(category)) ? { category } : { excludeCategories: await listOwnNumbers() };
}
