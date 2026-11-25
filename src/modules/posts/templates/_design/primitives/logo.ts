/**
 * Primitiva Logo — logo do negócio (upload) ou monograma + nome.
 *
 * Sem logo cadastrada, o motor desenha monograma (iniciais) em tipografia —
 * nunca caixa vazia. Quando a logo é clara demais sobre o fundo, uma
 * **placa de contraste** automática entra atrás (`plate`), resolvendo o
 * problema "logo some no fundo" visto no protótipo.
 */
import { h, type VNode } from "../../_shared/h";
import { nearestWeight } from "../fontPairs";
import { isHidden, wrapElement, type DesignCtx } from "./shared";

export type LogoOptions = {
  id: string;
  /** Data-URL da logo (upload do salão). Null → monograma. */
  src: string | null;
  /** Nome do negócio (alimenta o monograma). */
  name: string;
  x: number;
  y: number;
  size: number;
  shape?: "round" | "square" | "none";
  /** Placa branca atrás da logo (auto quando há src). */
  plate?: boolean;
  /** Cor da placa de contraste. */
  plateColor?: string;
  /** Cores do monograma. */
  monogramBg?: string;
  monogramColor?: string;
};

function monogramOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const pick = words.filter((w) => w.length > 2 || words.length === 1).slice(0, 2);
  const source = pick.length ? pick : words.slice(0, 2);
  return source.map((w) => w[0]).join("").toUpperCase();
}

export function logo(ctx: DesignCtx, opts: LogoOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  const shape = opts.shape ?? "round";
  const radius = shape === "round" ? "50%" : shape === "square" ? Math.round(opts.size * 0.18) : 0;
  const usePlate = opts.plate ?? Boolean(opts.src);

  if (opts.src) {
    const pad = Math.max(8, Math.round(opts.size * 0.12));
    const imageSize = Math.max(16, opts.size - pad * 2);
    const img = h("img", {
      src: opts.src,
      style: {
        width: usePlate ? imageSize : opts.size,
        height: usePlate ? imageSize : opts.size,
        objectFit: "cover" as const,
        borderRadius: radius,
      },
    });
    if (!usePlate) return wrapElement(ctx, opts.id, { x: opts.x, y: opts.y, w: opts.size, h: opts.size }, img);
    const plate = h(
      "div",
      {
        style: {
          width: opts.size,
          height: opts.size,
          boxSizing: "border-box" as const,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: pad,
          background: opts.plateColor ?? "rgba(255,255,255,0.92)",
          borderRadius: shape === "round" ? "50%" : Math.round(opts.size * 0.24),
        },
      },
      img
    );
    return wrapElement(ctx, opts.id, { x: opts.x, y: opts.y, w: opts.size, h: opts.size }, plate);
  }

  const initials = monogramOf(opts.name);
  if (!initials) return null; // sem logo e sem nome → sem bloco (regra de ouro)

  const family = ctx.fonts.heading;
  ctx.useFont(family);
  const node = h(
    "div",
    {
      style: {
        width: opts.size,
        height: opts.size,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: opts.monogramBg ?? ctx.colors.accent,
        borderRadius: radius,
        fontFamily: family,
        fontWeight: nearestWeight(family, 800),
        fontSize: Math.round(opts.size * 0.42),
        color: opts.monogramColor ?? ctx.colors.accentInk,
      },
    },
    initials
  );
  return wrapElement(ctx, opts.id, { x: opts.x, y: opts.y, w: opts.size, h: opts.size }, node);
}
