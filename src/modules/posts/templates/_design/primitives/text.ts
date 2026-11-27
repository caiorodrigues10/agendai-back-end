/**
 * Primitiva Text — texto posicional com fit automático e nudge.
 *
 *  - `fit`: reduz `fontSize` (passos de 2px, até `minFontSize`) enquanto a
 *    estimativa de linhas (fit.ts, o mesmo fator medido contra renders reais)
 *    ultrapassar a caixa `h`. Nunca estoura a zona do layout.
 *  - Caixa-alta automática para famílias sem minúsculas (Bebas Neue).
 *  - Peso mais próximo da face estática disponível (`nearestWeight`).
 *  - Sanitização acontece no resolve (entrada); aqui só sai o texto pronto.
 */
import { h, type VNode } from "../../_shared/h";
import { estimateWrappedLines } from "../../_engine/fit";
import { nearestWeight, textTransformFor } from "../fontPairs";
import { isHidden, textEffectStyle, wrapElement, type Align, type DesignCtx } from "./shared";

export type TextOptions = {
  id: string;
  value: string;
  x: number;
  y: number;
  w: number;
  h?: number;
  fontSize: number;
  /** Papel da família no par (título/corpo/manuscrita). */
  role?: "heading" | "body" | "script";
  fontWeight?: number;
  color: string;
  align?: Align;
  lineHeight?: number;
  letterSpacing?: number;
  uppercase?: boolean;
  /** Reduz a fonte até caber em `h` (estimativa conservadora). */
  fit?: boolean;
  /** Quando false, `ctx.textScale` não é aplicado (fit pré-calculado). */
  scale?: boolean;
  minFontSize?: number;
  opacity?: number;
  italic?: boolean;
};

const FIT_LINE_FACTOR = 0.74; // mesmo fator do estimateTitleH (medido em renders)

/**
 * Nodo de texto **sem posicionamento** (para compor dentro de blocos:
 * services-list, tagline, headline…). Aplica fit/caixa-alta/peso igual ao
 * `text()`; o chamador decide onde o nó entra na árvore.
 */
export function textNode(ctx: DesignCtx, opts: TextOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  const value = opts.value?.trim();
  if (!value) return null; // sem dado → sem bloco (regra de ouro)

  const role = opts.role ?? "body";
  const family = ctx.fonts[role];
  ctx.useFont(family);

  const scale = opts.scale === false ? 1 : ctx.textScale;
  let fontSize = Math.max(8, Math.round(opts.fontSize * scale));
  const lineHeight = opts.lineHeight ?? 1.1;
  const uppercase = opts.uppercase || textTransformFor(family) === "uppercase";
  const shown = uppercase ? value.toUpperCase() : value;

  if (opts.fit && opts.h) {
    const min = opts.minFontSize ?? Math.max(12, Math.round(fontSize * 0.55));
    while (fontSize > min && estimateWrappedLines(shown, fontSize, opts.w, FIT_LINE_FACTOR) * fontSize * lineHeight > opts.h) {
      fontSize -= 2;
    }
    // Ainda não coube? Corta com reticências na caixa (fitName é por largura).
    const lines = estimateWrappedLines(shown, fontSize, opts.w, FIT_LINE_FACTOR);
    if (lines * fontSize * lineHeight > opts.h && shown.length > 8) {
      const maxChars = Math.max(4, Math.floor((opts.w / fontSize) * 2.1));
      opts = { ...opts };
      if (shown.length > maxChars) opts.value = `${shown.slice(0, maxChars - 1).trimEnd()}…`;
    }
  }

  const weight = nearestWeight(family, opts.fontWeight ?? (role === "heading" ? 800 : 400));
  const node = h(
    "div",
    {
      style: {
        fontFamily: family,
        fontWeight: weight,
        fontSize,
        color: opts.color,
        lineHeight,
        textAlign: opts.align ?? ctx.align,
        ...(opts.letterSpacing !== undefined ? { letterSpacing: opts.letterSpacing } : {}),
        ...(opts.italic ? { fontStyle: "italic" } : {}),
        ...(opts.opacity !== undefined ? { opacity: opts.opacity } : {}),
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        ...textEffectStyle(ctx),
      },
    },
    uppercase ? String(opts.value).trim().toUpperCase() : String(opts.value).trim()
  );

  return node;
}

/** Texto posicional absoluto (com nudge) — caminho padrão dos layouts. */
export function text(ctx: DesignCtx, opts: TextOptions): VNode | null {
  const node = textNode(ctx, opts);
  if (!node) return null;
  return wrapElement(ctx, opts.id, { x: opts.x, y: opts.y, w: opts.w, h: opts.h }, node);
}
