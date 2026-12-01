/**
 * Política de minimização do conteúdo de design.
 *
 * A regra vem da configuração do segmento (`advertisingRestricted`), nunca do
 * nome do segmento. Para um segmento restrito, o conteúdo privado persistido
 * e a chave de cache podem guardar apenas o nome/área de atuação do serviço;
 * preço, promoção e validade promocional são removidos antes de qualquer
 * persistência ou renderização.
 */
import { designRenderDataSchema, type DesignData, type DesignRenderData } from "./spec";

/**
 * `designRenderDataSchema` (e não `designDataSchema`): este parser roda também
 * dentro de `renderDesign`, quando `data.logoUrl`/`data.photoUrl` já são
 * `data:` URI gerados pelo servidor. A validação de ENTRADA do cliente não
 * acontece aqui — ela acontece nas rotas, com `designDataSchema`.
 */
export function minimizeDesignData(
  data: DesignData | DesignRenderData | null | undefined,
  advertisingRestricted: boolean,
): DesignData {
  const parsed = designRenderDataSchema.parse(data ?? {});
  if (!advertisingRestricted) return parsed;

  const { promo: _promo, validUntil: _validUntil, ...safe } = parsed;
  return designRenderDataSchema.parse({
    ...safe,
    ...(parsed.services
      ? {
          services: parsed.services.map((service) => ({
            name: service.name,
            ...(service.icon ? { icon: service.icon } : {}),
          })),
        }
      : {}),
  });
}
