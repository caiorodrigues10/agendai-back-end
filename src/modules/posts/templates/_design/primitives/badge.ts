/**
 * Primitiva Badge — selo de promoção/destaque (pílula, círculo ou retângulo).
 *
 * Largura automática estimada pelo texto (conservador 0.62·fontSize por
 * caractere em caixa-alta) para o selo nunca cortar a própria label.
 */
import { h, type VNode } from "../../_shared/h";
import { nearestWeight, textTransformFor } from "../fontPairs";
import { isHidden, wrapElement, type DesignCtx } from "./shared";

export type BadgeOptions = {
  id: string;
  label: string;
  x: number;
  y: number;
  /** Largura fixa; omitido = estimada pelo label. */
  w?: number;
  h?: number;
  fontSize?: number;
  background: string;
  color: string;
  /** `pill` (redondo), `circle` (selo redondo), `rect` ou `ribbon`. */
  shape?: "pill" | "circle" | "rect" | "ribbon";
  role?: "heading" | "body";
  rotate?: number;
  paddingX?: number;
};

export function badge(ctx: DesignCtx, opts: BadgeOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  const label = opts.label?.trim();
  if (!label) return null; // selo vazio não renderiza (promoção ausente)

  const family = ctx.fonts[opts.role ?? "heading"];
  ctx.useFont(family);
  const uppercase = textTransformFor(family) === "uppercase";
  let shown = uppercase ? label.toUpperCase() : label;

  let fontSize = Math.max(12, Math.round((opts.fontSize ?? 30) * ctx.textScale));
  const isCircle = opts.shape === "circle";
  const targetW = isCircle ? (opts.w ?? opts.h ?? 160) : opts.w;
  if (targetW) {
    const available = Math.max(40, targetW - (isCircle ? 16 : Math.round(fontSize * 1.4)));
    while (fontSize > 12 && shown.length * fontSize * 0.62 > available) fontSize -= 1;
    const maxChars = Math.max(4, Math.floor(available / (fontSize * 0.62)));
    if (shown.length > maxChars) shown = `${shown.slice(0, Math.max(3, maxChars - 1)).trimEnd()}…`;
  }
  const paddingX = opts.paddingX ?? Math.round(fontSize * 0.7);
  const charW = fontSize * 0.62;
  const estW = Math.ceil(shown.length * charW + paddingX * 2);
  const w = isCircle ? (targetW ?? estW) : (targetW ?? estW);
  const hgt = opts.h ?? (isCircle ? w : Math.ceil(fontSize * 1.9));
  const radius = opts.shape === "rect" ? 8 : opts.shape === "ribbon" ? 6 : isCircle ? "50%" : 999;

  const node = h(
    "div",
    {
      style: {
        width: w,
        height: hgt,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center" as const,
        background: opts.background,
        borderRadius: radius,
        paddingLeft: isCircle ? 8 : paddingX,
        paddingRight: isCircle ? 8 : paddingX,
        boxSizing: "border-box" as const,
        ...(opts.rotate !== undefined
          ? { transform: `rotate(${opts.rotate}deg)`, transformOrigin: "center center" }
          : {}),
      },
    },
    h(
      "div",
      {
        style: {
          fontFamily: family,
          fontWeight: nearestWeight(family, opts.role === "body" ? 400 : 800),
          fontSize,
          color: opts.color,
          lineHeight: 1.05,
          whiteSpace: "pre-wrap" as const,
          wordBreak: "break-word" as const,
        },
      },
      shown
    )
  );

  return wrapElement(ctx, opts.id, { x: opts.x, y: opts.y, w, h: hgt }, node);
}
