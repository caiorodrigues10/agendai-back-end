/**
 * Motor de render em pilha de camadas.
 *
 * Um template devolve `Layer[]` ordenada. Para cada camada:
 *  - `photo`: sharp (fetch cacheado + resize/focal + blur + tint + mask).
 *  - `vector`: satori (fundo transparente) → resvg → PNG com alpha.
 * A composição é feita em ordem sobre uma base sólida (`bg`).
 *
 * Saída: com foto → JPEG q90 4:4:4; sem foto → PNG otimizado; prévia → JPEG q78.
 * (Nada de WebP no arquivo compartilhável — JPEG/PNG são seguros p/ IG/WhatsApp.)
 */
import sharp, { type Sharp, type OverlayOptions } from "sharp";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";
import { getEngineFonts } from "./fonts";
import { loadProcessedPhoto, previewRenderGet, previewRenderSet, PhotoError } from "./image";
import { coverCropGeometry } from "./photoCrop";
import type { Layer, PhotoLayer, VectorLayer, RenderSpec, RenderResult } from "./types";

/** Teto de peso do arte final (meta ≤400 KiB — seguro p/ IG/WhatsApp). */
export const MAX_EXPORT_BYTES = 400 * 1024;

/** Prévia: JPEG q75–80 (aqui 78), largura padrão 540. */
const PREVIEW_QUALITY = 78;
const PREVIEW_WIDTH = 540;

/**
 * Processa uma camada photo aplicando a regra "falha de foto → fallback do
 * segmento → nunca 500": tenta `src`; se falhar, tenta `fallbackSrc` (stock);
 * se nem isso der, devolve `null` e a camada sai do composto (fundo sólido).
 */
async function processPhotoLayerSafe(layer: PhotoLayer): Promise<Buffer | null> {
  const attempts =
    layer.fallbackSrc && layer.fallbackSrc !== layer.src ? [layer.src, layer.fallbackSrc] : [layer.src];
  for (const src of attempts) {
    try {
      return await processPhotoLayer({ ...layer, src });
    } catch {
      // foto falhou (fetch/host/bytes/decode) → tenta a próxima origem
    }
  }
  return null;
}

/** Processa uma camada photo → PNG RGBA do tamanho do rect (com alpha p/ masks). */
async function processPhotoLayer(layer: PhotoLayer): Promise<Buffer> {
  const { rect } = layer;
  // Cacheia pela URL (o JPEG ≤1080 é independente do rect — foco/corte
  // acontecem depois), p/ uma mesma foto não ocupar N entradas do LRU.
  const raw = await loadProcessedPhoto(layer.src);

  // Recorte cover + focal. A mesma matemática é usada na medição do scrim.
  const meta = await sharp(raw).metadata();
  const imgW = meta.width || rect.w;
  const imgH = meta.height || rect.h;
  let pipeline: Sharp;
  if ((layer.fit ?? "cover") === "contain") {
    pipeline = sharp(raw).resize(rect.w, rect.h, {
      fit: "contain",
      position: "centre",
    });
  } else {
    const crop = coverCropGeometry(imgW, imgH, rect.w, rect.h, layer.focal);
    pipeline = sharp(raw)
      .resize(crop.scaledWidth, crop.scaledHeight, { fit: "fill" })
      .extract({
        left: crop.left,
        top: crop.top,
        width: crop.width,
        height: crop.height,
      });
  }

  if (layer.blur && layer.blur > 0) pipeline = pipeline.blur(layer.blur);

  // Tinta (gradiente) via SVG composto por cima.
  let img = await pipeline.png().toBuffer();
  if (layer.tint) {
    const { color, opacity, angle = 135 } = layer.tint;
    const tintSvg = Buffer.from(
      `<svg width="${rect.w}" height="${rect.h}" xmlns="http://www.w3.org/2000/svg">` +
        `<defs><linearGradient id="t" gradientTransform="rotate(${angle} .5 .5)">` +
        `<stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/>` +
        `<stop offset="0.45" stop-color="${color}" stop-opacity="0"/>` +
        `</linearGradient></defs><rect width="100%" height="100%" fill="url(#t)"/></svg>`
    );
    img = await sharp(img).composite([{ input: tintSvg, blend: "over" }]).png().toBuffer();
  }

  // Máscara (circle/polygon) via alpha dest-in.
  const mask = layer.mask ?? "rect";
  if (mask === "circle" || mask === "polygon") {
    let maskSvg: string;
    if (mask === "circle") {
      const r = Math.min(rect.w, rect.h) / 2;
      maskSvg = `<svg width="${rect.w}" height="${rect.h}" xmlns="http://www.w3.org/2000/svg"><circle cx="${rect.w / 2}" cy="${rect.h / 2}" r="${r}" fill="#fff"/></svg>`;
    } else {
      const pts = layer.polygonPoints ?? "0,0 1,0 1,1";
      const abs = pts
        .split(" ")
        .map((p) => {
          const [x, y] = p.split(",").map(Number);
          return `${x * rect.w},${y * rect.h}`;
        })
        .join(" ");
      maskSvg = `<svg width="${rect.w}" height="${rect.h}" xmlns="http://www.w3.org/2000/svg"><polygon points="${abs}" fill="#fff"/></svg>`;
    }
    img = await sharp(img)
      .composite([{ input: Buffer.from(maskSvg), blend: "dest-in" }])
      .png()
      .toBuffer();
  }

  return img;
}

/** Renderiza uma camada vector (satori → resvg) em fundo transparente. */
async function renderVectorLayer(
  layer: VectorLayer,
  canvasW: number,
  canvasH: number,
  fontFamilies?: string[]
): Promise<{ png: Buffer; left: number; top: number }> {
  const w = layer.rect?.w ?? canvasW;
  const h = layer.rect?.h ?? canvasH;
  const svg = await satori(layer.node as never, {
    // Só as famílias usadas pela arte (cache LRU de preview inclui
    // `fontFamilies` na chave, então o hit continua fiel ao spec).
    fonts: getEngineFonts(fontFamilies),
    width: w,
    height: h,
    debug: false,
  });
  // O SVG do satori sai em <path> (glifos já convertidos, sem <text>) → resvg não
  // precisa de fonte nenhuma. Sem loadSystemFonts:false ele varre as fontes do SO
  // a cada instância (~1,4 s de latência intermitente). Nunca pôr <text> aqui.
  const png = Buffer.from(
    new Resvg(svg, {
      fitTo: { mode: "width", value: w },
      font: { loadSystemFonts: false },
    }).render().asPng()
  );
  return { png, left: layer.rect?.x ?? 0, top: layer.rect?.y ?? 0 };
}

/**
 * Codifica JPEG reduzindo qualidade até respeitar o teto de 400 KiB.
 * A primeira sequência preserva croma 4:4:4; se ainda não couber, usa 4:2:0
 * e chega até a qualidade mínima suportada pelo sharp.
 */
export async function encodeJpegWithinLimit(
  composed: Buffer,
  background: string,
): Promise<Buffer> {
  const encode = async (
    quality: number,
    chromaSubsampling: "4:4:4" | "4:2:0",
  ): Promise<Buffer> =>
    sharp(composed)
      .flatten({ background })
      .jpeg({ quality, chromaSubsampling, mozjpeg: true })
      .toBuffer();

  const fullChromaQualities = [90, 84, 78, 72, 66, 60, 54, 48, 42, 36, 30];
  let buffer = await encode(fullChromaQualities[0]!, "4:4:4");
  for (const quality of fullChromaQualities.slice(1)) {
    if (buffer.length <= MAX_EXPORT_BYTES) return buffer;
    buffer = await encode(quality, "4:4:4");
  }

  const reducedChromaQualities = [30, 26, 22, 18, 14, 10, 6, 2, 1];
  for (const quality of reducedChromaQualities) {
    if (buffer.length <= MAX_EXPORT_BYTES) return buffer;
    buffer = await encode(quality, "4:2:0");
  }

  if (buffer.length > MAX_EXPORT_BYTES) {
    throw new Error(`Arte excedeu o limite de ${MAX_EXPORT_BYTES} bytes mesmo na qualidade mínima`);
  }
  return buffer;
}

/**
 * Renderiza a pilha de camadas. Foto que falha cai no fallback do segmento e,
 * se nem ele responder, sai do composto — o motor nunca lança por causa de foto
 * (o chamador só vê erro para spec malformado; nunca 500 por foto).
 */
export async function renderPostLayers(spec: RenderSpec): Promise<RenderResult> {
  const t0 = performance.now();
  const { width, height, bg, layers } = spec;
  const hasPhoto = layers.some((l) => l.kind === "photo");

  // Prévia é pura função do spec → cache LRU (100) devolve o JPEG pronto.
  const previewKey = spec.preview ? JSON.stringify(spec) : null;
  if (previewKey) {
    const hit = previewRenderGet(previewKey);
    if (hit) {
      return {
        buffer: hit,
        mimeType: "image/jpeg",
        bytes: hit.length,
        timings: { photoMs: 0, vectorMs: 0, composeMs: 0, totalMs: performance.now() - t0 },
      };
    }
  }

  const composites: OverlayOptions[] = [];
  let photoMs = 0;
  let vectorMs = 0;

  for (const layer of layers) {
    if (layer.kind === "photo") {
      const p0 = performance.now();
      const png = await processPhotoLayerSafe(layer);
      photoMs += performance.now() - p0;
      if (png) composites.push({ input: png, left: layer.rect.x, top: layer.rect.y });
    } else {
      const v0 = performance.now();
      const { png, left, top } = await renderVectorLayer(layer, width, height, spec.fontFamilies);
      vectorMs += performance.now() - v0;
      composites.push({ input: png, left, top });
    }
  }

  const c0 = performance.now();
  let pipeline = sharp({ create: { width, height, channels: 4, background: bg } });
  if (composites.length) pipeline = pipeline.composite(composites);

  let buffer: Buffer;
  let mimeType: "image/jpeg" | "image/png";
  // Compõe uma única vez em PNG lossless. Todos os reencodes partem dos
  // mesmos pixels, portanto reduzir qualidade não altera dimensões/geometria.
  const composed = await pipeline.png().toBuffer();
  if (spec.preview) {
    // Prévia 540 = JPEG q78. O resize ocorre depois da composição.
    mimeType = "image/jpeg";
    buffer = await sharp(composed)
      .resize({ width: spec.previewWidth ?? PREVIEW_WIDTH, withoutEnlargement: true })
      .flatten({ background: bg })
      .jpeg({ quality: PREVIEW_QUALITY, chromaSubsampling: "4:4:4", mozjpeg: true })
      .toBuffer();
  } else if (spec.output === "png" || (!hasPhoto && spec.output !== "jpeg")) {
    mimeType = "image/png";
    buffer = await sharp(composed)
      .png({ compressionLevel: 9, palette: false })
      .toBuffer();
    // Teto de peso: preserva PNG/dimensões e reduz a paleta progressivamente.
    const paletteSteps = [
      { colours: 256, quality: 90 },
      { colours: 128, quality: 85 },
      { colours: 64, quality: 80 },
      { colours: 32, quality: 75 },
      { colours: 16, quality: 70 },
      { colours: 8, quality: 65 },
    ];
    for (const step of paletteSteps) {
      if (buffer.length <= MAX_EXPORT_BYTES) break;
      buffer = await sharp(composed)
        .png({
          compressionLevel: 9,
          palette: true,
          colours: step.colours,
          quality: step.quality,
          effort: 10,
        })
        .toBuffer();
    }
    // PNG com antialias/gradientes pode exceder o teto mesmo após a redução
    // de paleta. Nesse caso, troca somente o formato para JPEG com qualidade
    // progressiva; dimensões e conteúdo permanecem os mesmos.
    if (buffer.length > MAX_EXPORT_BYTES) {
      mimeType = "image/jpeg";
      buffer = await encodeJpegWithinLimit(composed, bg);
    }
  } else {
    mimeType = "image/jpeg";
    buffer = await encodeJpegWithinLimit(composed, bg);
  }
  if (previewKey) previewRenderSet(previewKey, buffer);
  const composeMs = performance.now() - c0;
  const totalMs = performance.now() - t0;

  return { buffer, mimeType, bytes: buffer.length, timings: { photoMs, vectorMs, composeMs, totalMs } };
}

export { PhotoError };
