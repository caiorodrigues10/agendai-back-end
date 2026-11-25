/**
 * Primitiva Icon — desenha paths SVG da biblioteca Lucide (ISC) via satori.
 *
 * O satori só consome VNodes (não string de SVG), então o markup dos paths
 * é parseado 1× por ícone e cacheado. Stroke segue o padrão Lucide
 * (viewBox 24, stroke-width 2, round); `color` entra por `stroke`.
 * Nada de emoji aqui — o sanitize.ts descarta emoji, selos usam isto.
 */
import { h, type VNode } from "../../_shared/h";
import { ICON_PATHS, type IconName } from "./icons";
import { isHidden, wrapElement, type DesignCtx } from "./shared";

export type IconOptions = {
  id: string;
  name: IconName;
  x: number;
  y: number;
  size: number;
  color: string;
  strokeWidth?: number;
  rotate?: number;
  opacity?: number;
};

const parsedCache = new Map<string, VNode[]>();

/** `"<path d=…/> <circle …/>"` → nós filhos do `<svg>` do satori. */
export function parseIconMarkup(markup: string): VNode[] {
  const cached = parsedCache.get(markup);
  if (cached) return cached;
  const nodes: VNode[] = [];
  const re = /<(path|circle|rect|line|polyline|polygon)\s+([^>]*?)\/>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markup)) !== null) {
    const [, tag, rawAttrs] = match;
    const props: Record<string, unknown> = {};
    const attrRe = /([a-zA-Z-]+)="([^"]*)"/g;
    let attr: RegExpExecArray | null;
    while ((attr = attrRe.exec(rawAttrs)) !== null) {
      const key = attr[1].replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      const num = Number(attr[2]);
      props[key] = key === "d" || Number.isNaN(num) ? attr[2] : num;
    }
    nodes.push(h(tag, props));
  }
  parsedCache.set(markup, nodes);
  return nodes;
}

/** Nodo SVG do ícone **sem posicionamento** (para compor em blocos). */
export function iconNode(ctx: DesignCtx, opts: IconOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  const markup = ICON_PATHS[opts.name];
  if (!markup) return null;

  return h(
    "svg",
    {
      width: opts.size,
      height: opts.size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: opts.color,
      strokeWidth: opts.strokeWidth ?? 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      ...(opts.opacity !== undefined ? { opacity: opts.opacity } : {}),
      ...(opts.rotate !== undefined
        ? { transform: `rotate(${opts.rotate}deg)`, transformOrigin: "center center" }
        : {}),
    },
    parseIconMarkup(markup)
  );
}

export function icon(ctx: DesignCtx, opts: IconOptions): VNode | null {
  const node = iconNode(ctx, opts);
  if (!node) return null;
  return wrapElement(ctx, opts.id, { x: opts.x, y: opts.y, w: opts.size, h: opts.size }, node);
}
