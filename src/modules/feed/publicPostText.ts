/**
 * Texto público do post.
 *
 * As colunas legadas (`title`/`ctaText`) guardam o que o dono digitou. Quando
 * estão vazias — posts antigos gravados sem título/CTA e posts novos salvos
 * pelo editor Design v3, que grava o texto em `designContent` — a leitura
 * pública usa o conteúdo canônico (`designContent.headline` /
 * `designContent.cta`) como fallback.
 *
 * O fallback é SOMENTE LEITURA: nada é gravado de volta no banco.
 */

export type PublicPostText = {
  title?: string;
  ctaText?: string;
};

type PublicPostTextSource = {
  title?: string | null;
  ctaText?: string | null;
  designContent?: unknown;
};

function firstNonEmpty(
  ...values: Array<string | null | undefined>
): string | undefined {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const normalized = value.trim();
    if (normalized) return normalized;
  }
  return undefined;
}

function designText(
  designContent: unknown,
  field: "headline" | "cta"
): string | undefined {
  if (
    typeof designContent !== "object" ||
    designContent === null ||
    Array.isArray(designContent)
  ) {
    return undefined;
  }
  const value = (designContent as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
}

/** Título e CTA públicos, com o fallback do Design v3 quando a coluna está vazia. */
export function resolvePublicPostText(post: PublicPostTextSource): PublicPostText {
  return {
    title: firstNonEmpty(
      post.title,
      designText(post.designContent, "headline")
    ),
    ctaText: firstNonEmpty(
      post.ctaText,
      designText(post.designContent, "cta")
    ),
  };
}
