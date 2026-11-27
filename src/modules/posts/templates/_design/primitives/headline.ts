/**
 * Primitiva Headline — chamada principal com **palavra de destaque**,
 * inclinação opcional (`skew`) e linha de acento abaixo.
 *
 * O destaque pinta só a ocorrência da `highlight` dentro do texto (o resto
 * fica na tinta normal) — o satori não faz inline-run, então o texto é
 * tokenizado por palavra em flex-wrap com cor por token (mesmo resultado
 * visual, quebra por palavra preservada).
 *
 * Regra de ouro: sem texto → sem bloco; `fit` encolhe a fonte até a caixa
 * (nunca estoura); a linha de acento é decoração (id próprio `…-rule`).
 */
import { h, type VNode } from "../../_shared/h";
import { estimateWrappedLines } from "../../_engine/fit";
import { nearestWeight, textTransformFor } from "../fontPairs";
import { isHidden, textEffectStyle, wrapElement, type Align, type DesignCtx } from "./shared";

const FIT_LINE_FACTOR = 0.74;

export type HeadlineOptions = {
  id: string;
  value: string;
  /** Trecho do texto pintado na cor de destaque (1ª ocorrência). */
  highlight?: string;
  x: number;
  y: number;
  w: number;
  h?: number;
  fontSize: number;
  color: string;
  /** Cor da palavra de destaque (default = accent do ctx). */
  highlightColor?: string;
  align?: Align;
  lineHeight?: number;
  letterSpacing?: number;
  uppercase?: boolean;
  italic?: boolean;
  fontWeight?: number;
  /** Inclinação em graus (ex.: -4 = ascendente). |skew| ≤ 8. */
  skew?: number;
  /** Linha de acento abaixo do texto (decoração). */
  accentRule?: boolean;
  accentRuleColor?: string;
  /** Largura da linha (default 45% da coluna). */
  accentRuleWidth?: number;
  fit?: boolean;
  minFontSize?: number;
};

const JUSTIFY: Record<Align, string> = { left: "flex-start", center: "center", right: "flex-end" };
const SELF: Record<Align, string> = { left: "flex-start", center: "center", right: "flex-end" };

export function headline(ctx: DesignCtx, opts: HeadlineOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  const raw = opts.value?.trim();
  if (!raw) return null; // sem chamada → sem bloco (regra de ouro)

  const family = ctx.fonts.heading;
  ctx.useFont(family);
  const uppercase = opts.uppercase || textTransformFor(family) === "uppercase";
  let shown = uppercase ? raw.toUpperCase() : raw;

  let fontSize = Math.max(10, Math.round(opts.fontSize * ctx.textScale));
  const lineHeight = opts.lineHeight ?? 1.06;

  if (opts.fit && opts.h) {
    const ruleH = opts.accentRule ? 24 : 0;
    const available = Math.max(24, opts.h - ruleH);
    const min = opts.minFontSize ?? Math.max(16, Math.round(fontSize * 0.5));
    while (fontSize > min && estimateWrappedLines(shown, fontSize, opts.w, FIT_LINE_FACTOR) * fontSize * lineHeight > available) {
      fontSize -= 2;
    }
    // Último recurso: corta por palavra e preserva a regra de acento.
    while (
      shown.length > 8 &&
      estimateWrappedLines(shown, fontSize, opts.w, FIT_LINE_FACTOR) * fontSize * lineHeight > available
    ) {
      const cut = Math.max(1, Math.floor(shown.length * 0.08));
      const base = shown.slice(0, Math.max(8, shown.length - cut)).trimEnd();
      const next = `${base.replace(/[\s,;:.-]+$/, "")}…`;
      if (next.length >= shown.length) break;
      shown = next;
    }
  }

  // Faixa da palavra de destaque (case-insensitive;1ª ocorrência).
  const needle = opts.highlight?.trim();
  let hlStart = -1;
  let hlEnd = -1;
  if (needle) {
    const idx = shown.toLowerCase().indexOf(needle.toUpperCase().toLowerCase());
    if (idx >= 0) {
      hlStart = idx;
      hlEnd = idx + needle.length;
    }
  }

  const weight = nearestWeight(family, opts.fontWeight ?? 800);
  const highlightColor = opts.highlightColor ?? ctx.colors.accent;

  // Tokenização por palavra com posição absoluta (mantém a cor do destaque
  // mesmo com quebra de linha no meio do trecho).
  const tokens: VNode[] = [];
  const wordRe = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = wordRe.exec(shown)) !== null) {
    const start = match.index;
    const inHighlight = hlStart >= 0 && start >= hlStart && start < hlEnd;
    tokens.push(
      h(
        "div",
        {
          style: {
            whiteSpace: "pre" as const,
            color: inHighlight ? highlightColor : opts.color,
            ...(opts.italic ? { fontStyle: "italic" as const } : {}),
          },
        },
        // Flex items não concatenam texto: preserva o separador entre palavras.
        `${match[0]}${match.index + match[0].length < shown.length ? " " : ""}`
      )
    );
  }

  const textBlock = h(
    "div",
    {
      style: {
        display: "flex" as const,
        flexWrap: "wrap" as const,
        justifyContent: JUSTIFY[opts.align ?? ctx.align],
        fontFamily: family,
        fontWeight: weight,
        fontSize,
        lineHeight,
        ...(opts.letterSpacing !== undefined ? { letterSpacing: opts.letterSpacing } : {}),
        ...(opts.skew
          ? { transform: `skewY(${Math.max(-8, Math.min(8, opts.skew))}deg)`, transformOrigin: "left top" }
          : {}),
        ...textEffectStyle(ctx),
      },
    },
    tokens
  );

  const children: unknown[] = [textBlock];
  if (opts.accentRule) {
    const ruleW = opts.accentRuleWidth ?? Math.round(opts.w * 0.45);
    children.push(
      h("div", {
        style: {
          width: ruleW,
          height: 8,
          marginTop: 16,
          borderRadius: 999,
          background: opts.accentRuleColor ?? ctx.colors.accent,
          alignSelf: SELF[opts.align ?? ctx.align],
        },
      })
    );
  }

  const node = h(
    "div",
    {
      style: {
        display: "flex" as const,
        flexDirection: "column" as const,
        width: opts.w,
        ...(opts.h !== undefined ? { height: opts.h } : {}),
      },
    },
    children
  );

  return wrapElement(ctx, opts.id, { x: opts.x, y: opts.y, w: opts.w, h: opts.h }, node);
}
