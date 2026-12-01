/**
 * Aritmética de dinheiro do motor de preço.
 *
 * O repositório guarda dinheiro em `Float` (reais). Somar `Float` diretamente
 * gera ruído binário (`0.1 + 0.2 = 0.30000000000000004`) e a comparação
 * "soma das linhas == total" quebraria.
 *
 * Por isso o motor trabalha **sempre em centavos inteiros** e só converte
 * para reais na borda (persistência / resposta HTTP). O arredondamento é
 * `Math.round` — metade para cima, simétrico para valores negativos — e é
 * aplicado UMA vez por operação, o que torna o resultado determinístico:
 * o mesmo carrinho produz sempre o mesmo total, em qualquer ordem de itens.
 */

/** Converte reais para centavos inteiros (arredondamento determinístico). */
export function toCents(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100);
}

/** Converte centavos inteiros para reais com 2 casas. */
export function fromCents(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return Math.round(cents) / 100;
}

/** Arredonda um valor em reais para centavos (sem converter para inteiro). */
export function roundMoney(value: number): number {
  return fromCents(toCents(value));
}

/**
 * Percentual sobre um valor em centavos → centavos de desconto.
 *
 * `Math.round(base * percent / 100)` arredonda em centavos (não em reais):
 * 3333 centavos × 15% = 499,95 centavos → 500 centavos = R$ 5,00.
 */
export function percentOfCents(baseCents: number, percent: number): number {
  if (!Number.isFinite(baseCents) || !Number.isFinite(percent)) return 0;
  if (baseCents <= 0 || percent <= 0) return 0;
  return Math.round((baseCents * percent) / 100);
}

/** Desconto nunca passa do preço base; o preço final nunca é negativo. */
export function clampDiscount(discountCents: number, baseCents: number): number {
  if (discountCents <= 0) return 0;
  if (baseCents <= 0) return 0;
  return Math.min(discountCents, baseCents);
}
