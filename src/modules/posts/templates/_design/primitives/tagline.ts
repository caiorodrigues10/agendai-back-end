/**
 * Primitiva Tagline — linha de apoio (legenda) com decoração opcional.
 *
 * `role: "script"` usa a família manuscrita do par (Caveat) para toques
 * editoriais; `rule` desenha um traço de acento ACIMA do texto (não reserva
 * espaço extra: a caixa `h` é do chamador e o traço vive dentro dela).
 * Sem texto → sem bloco (regra de ouro §1.3).
 */
import { h, type VNode } from "../../_shared/h";
import { estimateWrappedLines } from "../../_engine/fit";
import { textNode } from "./text";
import { isHidden, wrapElement, type Align, type DesignCtx } from "./shared";

export type TaglineOptions = {
  id: string;
  value: string;
  x: number;
  y: number;
  w: number;
  h?: number;
  fontSize: number;
  color: string;
  align?: Align;
  role?: "body" | "script";
  lineHeight?: number;
  letterSpacing?: number;
  uppercase?: boolean;
  italic?: boolean;
  opacity?: number;
  /** Traço de acento acima do texto. */
  rule?: boolean;
  ruleColor?: string;
  fit?: boolean;
  minFontSize?: number;
};

const SELF: Record<Align, string> = { left: "flex-start", center: "center", right: "flex-end" };

export function tagline(ctx: DesignCtx, opts: TaglineOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  const value = opts.value?.trim();
  if (!value) return null; // sem legenda → sem bloco

  // O fit encolhe a fonte enquanto a estimativa de linhas couber na caixa
  // descontando o traço (quando existir).
  const ruleH = opts.rule ? 22 : 0;
  let fontSize = Math.max(12, Math.round(opts.fontSize * ctx.textScale));
  const lineHeight = opts.lineHeight ?? 1.35;
  if (opts.fit && opts.h) {
    const avail = Math.max(24, opts.h - ruleH);
    const min = opts.minFontSize ?? Math.max(12, Math.round(fontSize * 0.6));
    while (fontSize > min && estimateWrappedLines(value, fontSize, opts.w, 0.74) * fontSize * lineHeight > avail) {
      fontSize -= 2;
    }
  }

  const node = textNode(ctx, {
    ...opts,
    fontSize,
    lineHeight,
    role: opts.role ?? "body",
    fit: false, // fit já resolvido acima (com desconto do traço)
    scale: false, // a escala global já foi incluída no fit
  });
  if (!node) return null;

  const children: unknown[] = [];
  if (opts.rule) {
    children.push(
      h("div", {
        style: {
          width: Math.min(120, Math.round(opts.w * 0.3)),
          height: 5,
          borderRadius: 999,
          background: opts.ruleColor ?? ctx.colors.accent,
          alignSelf: SELF[opts.align ?? ctx.align],
          marginBottom: 14,
        },
      })
    );
  }
  children.push(node);

  const wrapper = h(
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

  return wrapElement(ctx, opts.id, { x: opts.x, y: opts.y, w: opts.w, h: opts.h }, wrapper);
}
