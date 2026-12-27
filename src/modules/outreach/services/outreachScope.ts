import type { OutreachScope } from "./outreachNumbers";

/** Filtro Prisma por categoria. Sem recorte (ou sem números próprios) não filtra nada. */
export function categoryWhere(scope?: OutreachScope): { category?: string | { notIn: string[] } } {
  if (!scope) return {};
  if ("category" in scope) return { category: scope.category };
  return scope.excludeCategories.length ? { category: { notIn: scope.excludeCategories } } : {};
}
