/**
 * Primitiva CTA — botão de agendamento (fundo accent + rótulo).
 * Rótulo vem do dono (`ctaText`); sem rótulo o botão não existe.
 */
import { h, type VNode } from "../../_shared/h";
import { nearestWeight, textTransformFor } from "../fontPairs";
import { isHidden, wrapElement, type DesignCtx } from "./shared";

export type CtaOptions = {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  background: string;
  color: string;
  fontSize?: number;
  radius?: number;
  role?: "heading" | "body";
  /** Borda fina (estilos claros com botão outline). */
  border?: string;
};

export function cta(ctx: DesignCtx, opts: CtaOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  const label = opts.label?.trim();
  if (!label) return null; // sem CTA do dono → sem botão

  const family = ctx.fonts[opts.role ?? "heading"];
  ctx.useFont(family);
  let fontSize = Math.max(14, Math.round((opts.fontSize ?? 34) * ctx.textScale));
  const uppercase = textTransformFor(family) === "uppercase";
  let shown = uppercase ? label.toUpperCase() : label;
  const available = Math.max(80, opts.w - 64);
  while (fontSize > 14 && shown.length * fontSize * 0.58 > available) fontSize -= 1;
  const maxChars = Math.max(4, Math.floor(available / (fontSize * 0.58)));
  if (shown.length > maxChars) shown = `${shown.slice(0, Math.max(3, maxChars - 1)).trimEnd()}…`;

  const node = h(
    "div",
    {
      style: {
        width: opts.w,
        height: opts.h,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: opts.background,
        borderRadius: opts.radius ?? 999,
        paddingLeft: 32,
        paddingRight: 32,
        boxSizing: "border-box" as const,
        ...(opts.border ? { border: opts.border } : {}),
      },
    },
    h(
      "div",
      {
        style: {
          fontFamily: family,
          fontWeight: nearestWeight(family, opts.role === "body" ? 700 : 800),
          fontSize,
          color: opts.color,
          lineHeight: 1.1,
          textAlign: "center" as const,
          whiteSpace: "nowrap" as const,
        },
      },
      shown
    )
  );

  return wrapElement(ctx, opts.id, { x: opts.x, y: opts.y, w: opts.w, h: opts.h }, node);
}
