/**
 * Primitiva ServicesList — lista de serviços do dono (≤8 itens).
 *
 * Cada linha: [ícone opcional] nome …… preço (`fitPrice`). Preço ausente =
 * só o nome (nenhum "R$" inventado). Lista vazia → sem bloco (regra de
 * ouro §1.3). Larguras fixas por linha (sem depender de flex-grow no
 * satori): nome ocupa o espaço restante, preço é uma coluna à direita.
 *
 * `servicesListHeight()` devolve a altura do bloco ANTES de renderizar —
 * os layouts ancoram de baixo para cima sabendo quanto espaço ele ocupa.
 */
import { h, type VNode } from "../../_shared/h";
import { fitPrice } from "../../_engine/fit";
import { nearestWeight } from "../fontPairs";
import { ICON_PATHS, type IconName } from "./icons";
import { parseIconMarkup } from "./icon";
import { isHidden, wrapElement, type Align, type DesignCtx } from "./shared";

export type ServiceItem = {
  name: string;
  price?: number | null;
  /** Nome de ícone Lucide (do dono) — desconhecido = sem ícone. */
  icon?: string;
};

export type ServicesListOptions = {
  id: string;
  items: ServiceItem[];
  x: number;
  y: number;
  w: number;
  /** Altura de cada linha (default 64). */
  rowHeight?: number;
  fontSize?: number;
  /** Painel de fundo atrás da lista. */
  panel?: boolean;
  background?: string;
  color: string;
  priceColor?: string;
  accentColor?: string;
  radius?: number;
  align?: Align;
  /** Filete entre linhas. */
  divider?: boolean;
};

const PAD = 28;
const PRICE_COL_MIN = 150;
const PRICE_COL_MAX = 300;

function isIconName(value: string | undefined): value is IconName {
  return Boolean(value && value in ICON_PATHS);
}

/** Altura total do bloco (painel + N linhas) — para ancorar o layout. */
export function servicesListHeight(count: number, opts: { rowHeight?: number; panel?: boolean } = {}): number {
  if (count <= 0) return 0;
  const row = opts.rowHeight ?? 64;
  const inner = count * row;
  return opts.panel === false ? inner : inner + PAD * 2;
}

export function servicesList(ctx: DesignCtx, opts: ServicesListOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  const items = (opts.items ?? []).slice(0, 8);
  if (!items.length) return null; // sem serviços → sem bloco

  const rowH = opts.rowHeight ?? 64;
  const fontSize = Math.max(14, Math.round((opts.fontSize ?? 30) * ctx.textScale));
  const family = ctx.fonts.body;
  ctx.useFont(family);
  const headingFamily = ctx.fonts.heading;
  ctx.useFont(headingFamily);

  const iconSize = Math.round(fontSize * 1.15);
  const iconSlot = items.some((item) => isIconName(item.icon)) ? iconSize + 18 : 0;
  const hasPrices = items.some((item) => item.price !== null && item.price !== undefined);
  const priceCol = hasPrices
    ? Math.min(PRICE_COL_MAX, Math.max(PRICE_COL_MIN, Math.round(opts.w * 0.3)))
    : 0;

  const rows = items.map((item, index) => {
    const children: unknown[] = [];
    if (iconSlot) {
      children.push(
        h(
          "div",
          {
            style: {
              width: iconSlot - 18,
              height: iconSize,
              display: "flex" as const,
              alignItems: "center" as const,
              marginRight: 18,
            },
          },
          isIconName(item.icon)
            ? h(
                "svg",
                {
                  width: iconSize,
                  height: iconSize,
                  viewBox: "0 0 24 24",
                  fill: "none",
                  stroke: opts.accentColor ?? ctx.colors.accent,
                  strokeWidth: 2,
                  strokeLinecap: "round",
                  strokeLinejoin: "round",
                },
                parseIconMarkup(ICON_PATHS[item.icon as IconName])
              )
            : null
        )
      );
    }

    const nameW = opts.w - (opts.panel === false ? 0 : PAD * 2) - iconSlot - priceCol;
    children.push(
      h(
        "div",
        {
          style: {
            width: Math.max(80, nameW),
            fontFamily: family,
            fontWeight: nearestWeight(family, 400),
            fontSize,
            color: opts.color,
            lineHeight: 1.2,
            whiteSpace: "nowrap" as const,
            overflow: "hidden" as const,
          },
        },
        fitNameTo(item.name, fontSize, Math.max(80, nameW))
      )
    );

    if (priceCol) {
      const label = item.price === null || item.price === undefined ? "" : fitPrice(item.price);
      children.push(
        h(
          "div",
          {
            style: {
              width: priceCol,
              textAlign: "right" as const,
              fontFamily: headingFamily,
              fontWeight: nearestWeight(headingFamily, 700),
              fontSize,
              color: opts.priceColor ?? ctx.colors.accent,
              lineHeight: 1.2,
              whiteSpace: "nowrap" as const,
            },
          },
          label
        )
      );
    }

    const rowChildren: unknown[] = [
      h(
        "div",
        {
          style: {
            display: "flex" as const,
            flexDirection: "row" as const,
            alignItems: "center" as const,
            width: opts.w - (opts.panel === false ? 0 : PAD * 2),
            height: rowH,
            ...(opts.divider && index > 0
              ? { borderTop: `2px solid ${hexWithAlpha(opts.color, 0.18)}`, marginTop: 0 }
              : {}),
          },
        },
        children
      ),
    ];

    return h(
      "div",
      {
        style: {
          display: "flex" as const,
          flexDirection: "column" as const,
          width: opts.w - (opts.panel === false ? 0 : PAD * 2),
        },
      },
      rowChildren
    );
  });

  const list = h(
    "div",
    {
      style: {
        display: "flex" as const,
        flexDirection: "column" as const,
        justifyContent: "center" as const,
        width: opts.w - (opts.panel === false ? 0 : PAD * 2),
        height: items.length * rowH,
      },
    },
    rows
  );

  const inner =
    opts.panel === false
      ? list
      : h(
          "div",
          {
            style: {
              width: opts.w,
              padding: PAD,
              boxSizing: "border-box" as const,
              background: opts.background ?? ctx.colors.panel,
              borderRadius: opts.radius ?? 24,
              display: "flex" as const,
              flexDirection: "column" as const,
              justifyContent: "center" as const,
            },
          },
          list
        );

  return wrapElement(
    ctx,
    opts.id,
    { x: opts.x, y: opts.y, w: opts.w, h: servicesListHeight(items.length, opts) },
    inner
  );
}

/** Nome encurtado até caber na coluna (nunca quebra em2 linhas). */
function fitNameTo(name: string, fontSize: number, width: number): string {
  const maxChars = Math.max(4, Math.floor((width / fontSize) * 1.85));
  if (name.length <= maxChars) return name;
  return `${name.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/** `#RRGGBB` + alfa → `rgba(...)` (filetes sobre texto de qualquer cor). */
function hexWithAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9A-Fa-f]{6})$/.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
