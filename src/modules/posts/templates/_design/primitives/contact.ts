/**
 * Primitiva Contact — linha única de contatos (WhatsApp · Instagram · endereço).
 *
 * Só o que o dono preencheu: partes vazias são descartadas e, se nenhuma
 * sobrar, o bloco não renderiza (nada de placeholder de contato).
 * A linha encolhe (fontSize) até caber na largura da coluna.
 */
import { h, type VNode } from "../../_shared/h";
import { nearestWeight } from "../fontPairs";
import { isHidden, wrapElement, type Align, type DesignCtx } from "./shared";

export type ContactOptions = {
  id: string;
  /** Partes já formatadas (ex.: "(11) 99999-9999", "@loja", "Rua X, 10"). */
  parts: Array<string | null | undefined>;
  x: number;
  y: number;
  w: number;
  fontSize?: number;
  color: string;
  align?: Align;
  separator?: string;
  role?: "heading" | "body";
};

export function contact(ctx: DesignCtx, opts: ContactOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  const parts = opts.parts.map((p) => p?.trim()).filter((p): p is string => Boolean(p));
  if (!parts.length) return null; // sem contatos preenchidos → sem bloco

  const family = ctx.fonts[opts.role ?? "body"];
  ctx.useFont(family);
  const line = parts.join(opts.separator ?? "  ·  ");

  let fontSize = Math.max(14, Math.round((opts.fontSize ?? 26) * ctx.textScale));
  // Estimativa conservadora de largura (0.55·fontSize/caractere em corpo).
  while (fontSize > 14 && line.length * fontSize * 0.55 > opts.w) fontSize -= 1;
  const maxChars = Math.max(8, Math.floor(opts.w / (fontSize * 0.55)));
  const shown = line.length > maxChars ? `${line.slice(0, Math.max(7, maxChars - 1)).trimEnd()}…` : line;

  const node = h(
    "div",
    {
      style: {
        fontFamily: family,
        fontWeight: nearestWeight(family, opts.role === "heading" ? 700 : 400),
        fontSize,
        color: opts.color,
        textAlign: opts.align ?? ctx.align,
        shownHeight: 1.3,
        whiteSpace: "nowrap" as const,
        opacity: 0.92,
      },
    },
    shown
  );

  return wrapElement(
    ctx,
    opts.id,
    { x: opts.x, y: opts.y, w: opts.w, h: Math.ceil(fontSize * 1.3) },
    node
  );
}
