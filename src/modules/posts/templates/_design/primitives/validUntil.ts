/**
 * Primitiva ValidUntil — validade da oferta escrita pelo dono.
 *
 * O texto é LITERALMENTE o do dono (`data.validUntil`, ex.: "Válido até
 * 30/11") — o bloco só decora com o ícone de calendário; nunca prefixa
 * palavra própria (regra: texto renderizado pertence ao input).
 * Sem texto → sem bloco.
 */
import { h, type VNode } from "../../_shared/h";
import { nearestWeight } from "../fontPairs";
import { iconNode } from "./icon";
import { isHidden, wrapElement, type DesignCtx } from "./shared";

export type ValidUntilOptions = {
  id: string;
  value: string;
  x: number;
  y: number;
  fontSize?: number;
  /** Largura máxima disponível (a linha encolhe/corta dentro dela). */
  w?: number;
  color: string;
  background?: string;
  /** `pill` (com placa) ou `text` (só a linha com ícone). */
  shape?: "pill" | "text";
  rotate?: number;
};

export function validUntil(ctx: DesignCtx, opts: ValidUntilOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  let value = opts.value?.trim();
  if (!value) return null; // sem validade → sem bloco

  const family = ctx.fonts.body;
  ctx.useFont(family);
  let fontSize = Math.max(14, Math.round((opts.fontSize ?? 28) * ctx.textScale));
  const iconSize = Math.round(fontSize * 1.15);
  const padX = Math.round(fontSize * 0.8);
  const padY = Math.round(fontSize * 0.5);
  const maxWidth = opts.w;
  if (maxWidth) {
    const available = Math.max(80, maxWidth - iconSize - 12 - padX * 2);
    while (fontSize > 14 && value.length * fontSize * 0.56 > available) fontSize -= 1;
    const maxChars = Math.max(6, Math.floor(available / (fontSize * 0.56)));
    if (value.length > maxChars) value = `${value.slice(0, Math.max(5, maxChars - 1)).trimEnd()}…`;
  }

  const row = h(
    "div",
    {
      style: {
        display: "flex" as const,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        ...(opts.shape === "pill"
          ? {
              background: opts.background ?? "rgba(0,0,0,0.35)",
              paddingLeft: padX,
              paddingRight: padX,
              paddingTop: padY,
              paddingBottom: padY,
              borderRadius: 999,
            }
          : {}),
      },
    },
    h(
      "div",
      {
        style: {
          width: iconSize + 12,
          height: iconSize,
          display: "flex" as const,
          alignItems: "center" as const,
        },
      },
      iconNode(ctx, { id: `${opts.id}-icon`, name: "calendar-days", x: 0, y: 0, size: iconSize, color: opts.color })
    ),
    h(
      "div",
      {
        style: {
          fontFamily: family,
          fontWeight: nearestWeight(family, 600),
          fontSize,
          color: opts.color,
          lineHeight: 1.2,
          whiteSpace: "nowrap" as const,
        },
      },
      value
    )
  );

  // Largura estimada (ícone + texto) p/ o wrapper não apertar o conteúdo.
  const estW = Math.ceil(value.length * fontSize * 0.56 + iconSize + 12 + padX * 2) + 8;
  const estH = Math.ceil(fontSize * 1.2 + (opts.shape === "pill" ? padY * 2 : 0));

  return wrapElement(
    ctx,
    opts.id,
    { x: opts.x, y: opts.y, w: estW, h: estH },
    opts.rotate
      ? h("div", { style: { transform: `rotate(${opts.rotate}deg)`, transformOrigin: "left center" } }, row)
      : row
  );
}
