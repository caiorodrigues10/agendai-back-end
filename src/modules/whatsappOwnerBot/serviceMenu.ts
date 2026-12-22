/** Menu de serviços por tipo (categoria do salão), com preços. */
export type MenuService = {
  id: string;
  name: string;
  price?: number | null;
  categoryName?: string | null;
};

const OTHERS = "Outros";

export function formatPrice(value: number): string {
  return `R$ ${value.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

/** Tipos para escolher primeiro; vazio quando há só um (vai direto ao serviço). */
export function serviceCategories(services: MenuService[]): string[] {
  const names = [...new Set(services.map((service) => service.categoryName || OTHERS))].sort(
    (a, b) => Number(a === OTHERS) - Number(b === OTHERS) || a.localeCompare(b, "pt-BR")
  );
  return names.length > 1 ? names : [];
}

export function servicesOfCategory<T extends MenuService>(services: T[], category: string): T[] {
  return services.filter((service) => (service.categoryName || OTHERS) === category);
}

export function numbered(lines: string[]): string {
  return lines.map((line, index) => `${index + 1}. ${line}`).join("\n");
}

export function serviceLines(services: MenuService[]): string {
  return numbered(
    services.map((service) =>
      service.price ? `${service.name} — ${formatPrice(service.price)}` : service.name
    )
  );
}
