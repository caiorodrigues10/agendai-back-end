/**
 * Guarda de contraste do gerador de designs (Fase 1, item 4).
 *
 *  - Texto × fundo sólido/painel: WCAG AA (≥4,5:1). Abaixo disso o motor
 *    escolhe a tinta de maior contraste (`accentInkFor`) e devolve warning —
 *    o flyer nunca sai com texto ilegível.
 *  - Texto × foto: mede a luminância média da ZONA do texto com `sharp.stats()`
 *    e devolve a opacidade de scrim necessária para chegar a 4,5:1 (mais
 *    robusto que overlay fixo: foto clara ganha scrim forte, foto escura, nenhum).
 */
import sharp from "sharp";
import type { Stats as SharpStats } from "sharp";
import { accentInkFor, contrastRatio } from "../_engine/tokens";
import { coverCropGeometry, type PhotoFocal } from "../_engine/photoCrop";

export type Rect = { x: number; y: number; w: number; h: number };

export type ContrastResult = {
  color: string;
  /** A tinta original foi trocada para garantir AA. */
  adjusted: boolean;
  ratio: number;
};

/** Texto sobre cor sólida: garante ≥ `min` trocando a tinta se preciso. */
export function ensureTextColor(textColor: string, background: string, min = 4.5): ContrastResult {
  const original = contrastRatio(textColor, background);
  if (original >= min) return { color: textColor, adjusted: false, ratio: original };
  const ink = accentInkFor(background);
  const fixed = contrastRatio(ink, background);
  // Escolhe a melhor entre a tinta calculada e o próprio preto/branco puro.
  const black = contrastRatio("#000000", background);
  const white = contrastRatio("#FFFFFF", background);
  const best = black >= white ? "#000000" : "#FFFFFF";
  const bestRatio = Math.max(fixed, black, white);
  const color = bestRatio >= fixed ? best : ink;
  return { color, adjusted: true, ratio: Math.max(original, bestRatio) };
}

/**
 * Escolhe uma tinta que mantenha contraste AA em TODAS as superfícies onde
 * o texto pode aparecer (fundo + painel). Overrides livres podem trocar só o
 * fundo e deixar a paleta original ilegível; esta guarda evita isso.
 */
export function ensureTextColorAcross(
  textColor: string,
  surfaces: string[],
  min = 4.5
): ContrastResult {
  const unique = [...new Set(surfaces.filter(Boolean))];
  if (!unique.length) return ensureTextColor(textColor, "#FFFFFF", min);
  const originalRatios = unique.map(surface => contrastRatio(textColor, surface));
  const originalMin = Math.min(...originalRatios);
  if (originalMin >= min) {
    return { color: textColor, adjusted: false, ratio: originalMin };
  }

  const candidates = ["#000000", "#FFFFFF", "#0A0A0A"];
  let best = candidates[0];
  let bestRatio = -1;
  for (const candidate of candidates) {
    const candidateMin = Math.min(...unique.map(surface => contrastRatio(candidate, surface)));
    if (candidateMin > bestRatio) {
      best = candidate;
      bestRatio = candidateMin;
    }
  }
  return { color: best, adjusted: true, ratio: bestRatio };
}

export type ZoneMean = { r: number; g: number; b: number; luminance: number };

/** Média RGB + luminância relativa (WCAG) de um retângulo da foto. */
function statsToMean(stats: SharpStats): ZoneMean {
  const channels = stats.channels;
  const r = channels[0]?.mean ?? 128;
  const g = channels[1]?.mean ?? r;
  const b = channels[2]?.mean ?? r;
  const f = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const luminance = 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  return { r, g, b, luminance };
}

/**
 * Média da zona `zone` (coords do canvas) sobre a foto retangular `rect`.
 * `src` = data-URL/URL/stock key (processado pelo mesmo caminho do motor).
 * Devolve `null` quando a zona não intersecta a foto ou a foto falha — o
 * chamador usa um scrim padrão (nunca quebra o render por medição).
 */
export async function measurePhotoZone(
  src: string,
  rect: Rect,
  zone: Rect,
  focal?: PhotoFocal
): Promise<ZoneMean | null> {
  const overlap = {
    x: Math.max(rect.x, zone.x),
    y: Math.max(rect.y, zone.y),
    w: Math.min(rect.x + rect.w, zone.x + zone.w) - Math.max(rect.x, zone.x),
    h: Math.min(rect.y + rect.h, zone.y + zone.h) - Math.max(rect.y, zone.y),
  };
  if (overlap.w <= 0 || overlap.h <= 0) return null;
  try {
    const { loadProcessedPhoto } = await import("../_engine/image");
    const raw = await loadProcessedPhoto(src);
    const meta = await sharp(raw).metadata();
    const imgW = meta.width || rect.w;
    const imgH = meta.height || rect.h;
    // Exatamente o mesmo recorte cover/focal do render final.
    const crop = coverCropGeometry(imgW, imgH, rect.w, rect.h, focal);
    // Janela exibida = o mesmo recorte que o motor desenha (`crop.width/height`
    // a partir de `crop.left/top`); a zona do canvas é mapeada para dentro dela.
    const dx = Math.max(0, Math.min(overlap.x - rect.x, Math.max(0, crop.width - 1)));
    const dy = Math.max(0, Math.min(overlap.y - rect.y, Math.max(0, crop.height - 1)));
    const left = crop.left + dx;
    const top = crop.top + dy;
    // `sharp.stats()` calcula sobre a imagem INTEIRA e ignora um `extract`
    // pendente: a zona precisa ser materializada antes de medir, senão o scrim
    // é calibrado pela média da foto toda (e o focal é descartado).
    const { data, info } = await sharp(raw)
      .resize(crop.scaledWidth, crop.scaledHeight, { fit: "fill" })
      .extract({
        left,
        top,
        width: Math.max(1, Math.min(overlap.w, crop.width - dx)),
        height: Math.max(1, Math.min(overlap.h, crop.height - dy)),
      })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const stats = await sharp(data, {
      raw: { width: info.width, height: info.height, channels: info.channels },
    }).stats();
    return statsToMean(stats);
  } catch {
    return null;
  }
}

/**
 * Opacidade de scrim (0..0.8, passos de 0.05) necessária para o texto
 * `textColor` sobre a média da zona atingir `target` (4,5:1). O scrim
 * aproxima a foto escurecendo a média na proporção `(1 - alpha)`.
 */
export function scrimOpacity(mean: ZoneMean, textColor: string, target = 4.5): number {
  const blend = (alpha: number): string => {
    const r = Math.round(mean.r * (1 - alpha));
    const g = Math.round(mean.g * (1 - alpha));
    const b = Math.round(mean.b * (1 - alpha));
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  };
  for (let alpha = 0; alpha <= 0.8001; alpha += 0.05) {
    const a = Math.round(alpha * 100) / 100;
    if (contrastRatio(textColor, blend(a)) >= target) return a;
  }
  return 0.8;
}
