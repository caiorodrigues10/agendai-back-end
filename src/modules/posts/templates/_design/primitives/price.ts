/**
 * Primitiva Price — valor em reais com formatação pt-BR (fitPrice).
 *
 * Preço é opcional por serviço: sem valor o bloco não renderiza (regra de
 * ouro — nenhum "R$" inventado). `fitPrice(null)` só é usado quando o
 * layout decide explicitamente exibir "sob consulta".
 */
import { fitPrice } from "../../_engine/fit";
import { text, type TextOptions } from "./text";
import type { DesignCtx } from "./shared";

export type PriceOptions = Omit<TextOptions, "value" | "id"> & {
  id: string;
  /** Número ou null/undefined (não renderiza). */
  value: number | null | undefined;
  /** Exibe "sob consulta" quando ausente (só se o layout pedir). */
  showPlaceholder?: boolean;
  from?: boolean;
  hideCents?: boolean;
};

export function price(ctx: DesignCtx, opts: PriceOptions): ReturnType<typeof text> {
  if (opts.value === null || opts.value === undefined) {
    if (!opts.showPlaceholder) return null;
  }
  const label = fitPrice(opts.value, { from: opts.from, hideCents: opts.hideCents });
  return text(ctx, { ...opts, value: label });
}
