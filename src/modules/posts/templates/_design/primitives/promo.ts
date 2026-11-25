/**
 * Primitiva PromoBadge — selo de promoção do dono (Fase 2).
 *
 * Cinco tipos, todos derivados do dado do dono (nada inventado):
 *  - `percent`  → "20%" + `promoLabel`/`promoUnit` opcionais;
 *  - `money`    → "R$ 50" + `promoLabel`/`promoUnit` opcionais;
 *  - `from-to`  → "R$ 80 → R$ 55" + `promoLabel`/`promoUnit` opcionais;
 *  - `free`     → `promoLabel` (obrigatório) + `promoUnit` opcional;
 *  - `custom`   → `promoLabel` (obrigatório) + `promoUnit` opcional.
 *
 * O render NUNCA acrescenta "OFF", "GRÁTIS", "de", "por" ou qualquer outro
 * texto: `promoLabel` e `promoUnit` são campos do dono. Sem promoção (ou
 * elemento oculto) → sem bloco. O gate do segmento
 * (`advertisingRestricted`) remove `data.promo` antes do resolve.
 */
import { fitPrice } from "../../_engine/fit";
import { badge, type BadgeOptions } from "./badge";
import type { DesignPromo } from "../spec";
import type { DesignCtx } from "./shared";

export type PromoBadgeOptions = Omit<BadgeOptions, "label"> & {
  id: string;
  promo: DesignPromo | null | undefined;
  /** Selos circulares quebram em 2 linhas (ex.: "20%" / "de desconto"). */
  multiline?: boolean;
};

/** Partes textuais do dono, na ordem em que aparecem no selo. */
function ownerPromoText(promo: DesignPromo): string[] {
  return [promo.promoLabel?.trim(), promo.promoUnit?.trim()].filter(
    (value): value is string => Boolean(value)
  );
}

/**
 * Rótulo final da promoção (puro — testável sem render).
 *
 * A saída pode conter apenas:
 *  1. valor numérico/currency derivado do campo numérico do dono; e
 *  2. `promoLabel`/`promoUnit`, literalmente fornecidos pelo dono.
 */
export function promoLabel(promo: DesignPromo, multiline = false): string {
  const suffix = ownerPromoText(promo);
  const join = (main: string): string => {
    if (!suffix.length) return main;
    const tail = suffix.join(" · ");
    if (!main) return tail;
    return multiline ? `${main}\n${tail}` : `${main} ${tail}`;
  };

  switch (promo.kind) {
    case "percent":
      return join(`${promo.percent ?? 0}%`);
    case "money":
      return join(fitPrice(promo.amount ?? 0));
    case "from-to":
      return join(`${fitPrice(promo.from ?? 0)} → ${fitPrice(promo.to ?? 0)}`);
    case "free":
    case "custom":
    default:
      return join("");
  }
}

export function promoBadge(ctx: DesignCtx, opts: PromoBadgeOptions): ReturnType<typeof badge> {
  if (!opts.promo) return null; // sem promoção do dono → sem selo
  if (ctx.visible(opts.id) === false) return null;
  const label = promoLabel(opts.promo, opts.multiline ?? opts.shape === "circle");
  if (!label.trim()) return null;
  return badge(ctx, { ...opts, label });
}
