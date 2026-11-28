/**
 * Registro canônico das artes de apoio do Design v3 (`stocks/gen`).
 *
 * As chaves são determinísticas: `<segmento>-a|b|c`. As 69 variantes físicas
 * curadas vivem em `templates/assets/stocks/gen/`; `-a` continua sendo o
 * fallback explícito caso uma variante específica não esteja disponível.
 *
 * Este registro é a ÚNICA allowlist de stock do motor: qualquer chave fora
 * dele é recusada (`PhotoError`), então o motor nunca resolve um arquivo
 * arbitrário em disco.
 */
export const DESIGN_STOCK_FILES: Record<string, string> = {
  "barbershop": "barbershop-a.jpg",
  "hair-salon": "hair-salon-a.jpg",
  "beauty-studio": "beauty-studio-a.jpg",
  "nail-studio": "nail-studio-a.jpg",
  "lash-brow-studio": "lash-brow-studio-a.jpg",
  "aesthetics": "aesthetics-a.jpg",
  "spa": "spa-a.jpg",
  "petshop": "petshop-a.jpg",
  "makeup-studio": "makeup-studio-a.jpg",
  "physiotherapy": "physiotherapy-a.jpg",
  "nutrition": "nutrition-a.jpg",
  "psychotherapy": "psychotherapy-a.jpg",
  "veterinary": "veterinary-a.jpg",
  "car-wash": "car-wash-a.jpg",
  "auto-repair": "auto-repair-a.jpg",
  "photo-studio": "photo-studio-a.jpg",
  "tattoo-piercing": "tattoo-piercing-a.jpg",
  "coaching": "coaching-a.jpg",
  "private-classes": "private-classes-a.jpg",
  "tech-support": "tech-support-a.jpg",
  "home-services": "home-services-a.jpg",
  "law-firm": "law-firm-a.jpg",
  "other": "other-a.jpg",
};

/** Mapa exato das 69 variantes físicas (`-a`, `-b`, `-c`). */
export const DESIGN_STOCK_VARIANT_FILES: Record<string, string> = Object.fromEntries(
  Object.keys(DESIGN_STOCK_FILES).flatMap((base) =>
    ["a", "b", "c"].map((variant) => [`${base}-${variant}`, `${base}-${variant}.jpg`])
  )
);

/** Todas as 69 chaves de stock registradas (`-a`, `-b`, `-c`). */
export const DESIGN_STOCK_KEYS: string[] = Object.keys(DESIGN_STOCK_VARIANT_FILES);

/** Resolve a variante pedida preservando o sufixo (`-a`, `-b` ou `-c`). */
export function resolveDesignStockKey(key: string): string | null {
  return key in DESIGN_STOCK_VARIANT_FILES ? key : null;
}

/**
 * Resolve a chave pedida para os nomes de arquivo canônicos.
 *
 * `null` = chave fora do registro (o motor recusa com `PhotoError`).
 */
export function designStockFileNames(key: string): string[] | null {
  const exactKey = resolveDesignStockKey(key);
  const base = key.replace(/-(?:a|b|c)$/, "");
  const baseFile = DESIGN_STOCK_FILES[base];
  if (!exactKey && !baseFile) return null;
  const names = [
    ...(exactKey ? [DESIGN_STOCK_VARIANT_FILES[exactKey]!] : []),
    ...(baseFile ? [baseFile] : []),
  ];
  // A variante `-a` é o fallback explícito; quando a chave pedida já é a
  // variante `-a`, a lista não repete o mesmo arquivo.
  return [...new Set(names)];
}
