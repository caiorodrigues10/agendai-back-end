import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

/** Templates legados (PNG em `modules/posts/assets`). */
const files: Record<string, string> = {
  salon: "salon-editorial.png",
  barber: "barber-editorial.png",
  beauty: "beauty-editorial.png",
  "promo-offer": "promo-offer-graphite.png",
  "promo-service": "promo-service-graphite.png",
  "promo-beauty": "promo-beauty-ivory.png",
  "promo-agenda": "promo-agenda-graphite.png",
  "promo-menu": "promo-menu-graphite.png",
  "promo-notice": "promo-notice-ivory.png",
  "promo-editorial": "promo-editorial-dark.png",
  "promo-flash": "promo-flash-copper.png",
  "promo-combo": "promo-combo-graphite.png",
  "promo-slots": "promo-slots-premium.png",
  "promo-beauty-luxe": "promo-beauty-luxe.png",
  "promo-gift": "promo-gift-card.png",
  "promo-loyalty": "promo-loyalty-reward.png",
  "promo-review": "promo-review-warm.png",
  "promo-launch": "promo-launch-premium.png",
};
const cache = new Map<string, string>();

/**
 * Arte de apoio opcional da Fase 2. As chaves são determinísticas:
 * `<segmento>-a|b|c`. As 69 variantes físicas curadas estão em
 * `templates/assets/stocks/gen/`; `-a` continua sendo o fallback explícito
 * caso uma variante específica não esteja disponível.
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

/** Generated illustrative stock; never used for actual client results or before/after. */
export function loadPostStockImage(key: string | undefined): string | null {
  if (!key || !files[key]) return null;
  if (cache.has(key)) return cache.get(key)!;
  const candidates = [
    path.join(process.cwd(), "src/modules/posts/assets", files[key]),
    path.join(process.cwd(), "dist/modules/posts/assets", files[key]),
  ];
  const file = candidates.find(candidate => existsSync(candidate));
  if (!file) return null;
  const dataUrl = `data:image/png;base64,${readFileSync(file).toString("base64")}`;
  cache.set(key, dataUrl);
  return dataUrl;
}

/** Carrega a arte de apoio do gerador v3 como data-URL. */
export function loadDesignStockImage(key: string | undefined): string | null {
  if (!key) return null;
  const exactKey = resolveDesignStockKey(key);
  if (!exactKey) return null;
  const cacheKey = `design:${exactKey}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey)!;
  const base = exactKey.replace(/-(?:a|b|c)$/, "");
  const fileNames = [
    DESIGN_STOCK_VARIANT_FILES[exactKey]!,
    DESIGN_STOCK_FILES[base]!,
  ];
  const candidates = fileNames.flatMap((fileName) => [
    path.join(process.cwd(), "src/modules/posts/templates/assets/stocks/gen", fileName),
    path.join(process.cwd(), "dist/modules/posts/templates/assets/stocks/gen", fileName),
  ]);
  const file = candidates.find(candidate => existsSync(candidate));
  if (!file) return null;
  const dataUrl = `data:image/jpeg;base64,${readFileSync(file).toString("base64")}`;
  cache.set(cacheKey, dataUrl);
  return dataUrl;
}
