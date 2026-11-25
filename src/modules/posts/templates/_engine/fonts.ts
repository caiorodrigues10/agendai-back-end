/**
 * Registry de fontes do motor — TTF estáticos OFL, carregados 1× (lazy).
 *
 * O "frio" do satori (parse de fontes, ~1,4 s) é pago uma única vez POR
 * FAMÍLIA quando ela é usada; depois todos os renders daquela família são
 * "quentes". Cada worker thread tem o próprio registry (singleton por
 * processo/thread).
 *
 * Famílias: 10 no total (Fase 1 + Fase 2 do gerador de designs). O carregamento é
 * preguiçoso por família — `getEngineFonts(["Poppins"])` só lê os arquivos
 * da Poppins — e o warm-up do worker aquece só as famílias mais usadas
 * (Montserrat/Inter, legado dos 26 modelos). O `RenderSpec.fontFamilies`
 * diz ao motor quais famílias a arte usa, e `render.ts` passa só elas ao
 * satori (menos parse e memória por chamada).
 */
import fs from "node:fs";
import path from "node:path";

export type FontWeight = 400 | 500 | 600 | 700 | 800 | 900;

export type EngineFont = {
  name: string;
  data: ArrayBuffer;
  weight: FontWeight;
  style: "normal";
};

const FONT_DIR_CANDIDATES = [
  // dev (src) — e o bundle do worker compilado (shared/infra/worker → raiz)
  path.join(__dirname, "..", "assets", "fonts"),
  // bundle compilado do worker: dist/shared/infra/worker → dist/…
  path.join(__dirname, "..", "..", "..", "modules", "posts", "templates", "assets", "fonts"),
  // build (dist) — assets copiados pelo tsup onSuccess
  path.join(process.cwd(), "dist", "modules", "posts", "templates", "assets", "fonts"),
  path.join(process.cwd(), "src", "modules", "posts", "templates", "assets", "fonts"),
];

/** Catálogo de famílias → arquivos estáticos (TTF) e pesos disponíveis. */
const FAMILY_FILES: Record<string, Array<{ file: string; weight: FontWeight }>> = {
  Montserrat: [
    { file: "Montserrat-ExtraBold.ttf", weight: 800 },
    { file: "Montserrat-Black.ttf", weight: 900 },
  ],
  Inter: [
    { file: "Inter-Regular.ttf", weight: 400 },
    { file: "Inter-Medium.ttf", weight: 500 },
    { file: "Inter-Bold.ttf", weight: 700 },
  ],
  // ── Fase 1 do gerador de designs (6 famílias OFL novas, TTF estático) ──
  "Playfair Display": [
    { file: "PlayfairDisplay-Regular.ttf", weight: 400 },
    { file: "PlayfairDisplay-Bold.ttf", weight: 700 },
  ],
  "DM Serif Display": [{ file: "DMSerifDisplay-Regular.ttf", weight: 400 }],
  Poppins: [
    { file: "Poppins-Regular.ttf", weight: 400 },
    { file: "Poppins-SemiBold.ttf", weight: 600 },
    { file: "Poppins-Bold.ttf", weight: 700 },
  ],
  // Bebas Neue só tem caixa-alta: layouts que a usam aplicam uppercase.
  "Bebas Neue": [{ file: "BebasNeue-Regular.ttf", weight: 400 }],
  Oswald: [
    { file: "Oswald-Regular.ttf", weight: 400 },
    { file: "Oswald-SemiBold.ttf", weight: 600 },
    { file: "Oswald-Bold.ttf", weight: 700 },
  ],
  Caveat: [
    { file: "Caveat-Regular.ttf", weight: 400 },
    { file: "Caveat-Bold.ttf", weight: 700 },
  ],
  // ── Fase 2 (2 famílias novas, TTF estático OFL) ──────────────────────────
  // Anton: display de alto impacto (uma face,400).
  Anton: [{ file: "Anton-Regular.ttf", weight: 400 }],
  // Barlow Condensed: corpo condensado (3 faces estáticas).
  "Barlow Condensed": [
    { file: "BarlowCondensed-Regular.ttf", weight: 400 },
    { file: "BarlowCondensed-SemiBold.ttf", weight: 600 },
    { file: "BarlowCondensed-Bold.ttf", weight: 700 },
  ],
};

/** Famílias carregadas no warm-up do worker (legado + as 2 mais usadas). */
const WARM_FAMILIES = ["Montserrat", "Inter"];

/** Famílias conhecidas (para validação de `RenderSpec.fontFamilies`). */
export const ENGINE_FONT_FAMILIES = Object.keys(FAMILY_FILES);

let dirCache: string | null = null;
const loadedFamilies = new Map<string, EngineFont[]>();

function resolveFontDir(): string {
  if (dirCache) return dirCache;
  const dir = FONT_DIR_CANDIDATES.find((c) => fs.existsSync(c));
  if (!dir) {
    throw new Error(`Diretório de fontes do motor não encontrado. Candidatos: ${FONT_DIR_CANDIDATES.join(", ")}`);
  }
  dirCache = dir;
  return dir;
}

/** Carrega 1 família (1×). Chamadas seguintes reutilizam o cache da família. */
function loadFamily(family: string): EngineFont[] {
  const cached = loadedFamilies.get(family);
  if (cached) return cached;
  const entries = FAMILY_FILES[family];
  if (!entries) {
    throw new Error(
      `Família de fonte desconhecida: "${family}". Disponíveis: ${ENGINE_FONT_FAMILIES.join(", ")}`
    );
  }
  const dir = resolveFontDir();
  const fonts: EngineFont[] = entries.map(({ file, weight }) => {
    const buf = fs.readFileSync(path.join(dir, file));
    return {
      name: family,
      data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
      weight,
      style: "normal" as const,
    };
  });
  loadedFamilies.set(family, fonts);
  return fonts;
}

/**
 * Fontes para o satori: só as famílias pedidas (lazy por família).
 * Sem lista = conjunto de warm-up (Montserrat/Inter — legado dos modelos v1).
 */
export function getEngineFonts(families?: string[]): EngineFont[] {
  const names = families && families.length ? families : WARM_FAMILIES;
  const fonts: EngineFont[] = [];
  for (const family of names) fonts.push(...loadFamily(family));
  return fonts;
}

/** Famílias de warm-up já carregadas? (métrica de "frio por worker"). */
export function fontsWarm(): boolean {
  return WARM_FAMILIES.every((family) => loadedFamilies.has(family));
}

/** Famílias já carregadas neste processo (diagnóstico/testes). */
export function loadedFontFamilies(): string[] {
  return [...loadedFamilies.keys()];
}
