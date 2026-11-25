/**
 * Política de minimização do conteúdo de design.
 *
 * A regra vem da configuração do segmento (`advertisingRestricted`), nunca do
 * nome do segmento. Para um segmento restrito, o conteúdo privado persistido
 * e a chave de cache podem guardar apenas o nome/área de atuação do serviço;
 * preço, promoção e validade promocional são removidos antes de qualquer
 * persistência ou renderização.
 */
import { designDataSchema, type DesignData } from "./spec";

export function minimizeDesignData(
  data: DesignData | null | undefined,
  advertisingRestricted: boolean,
): DesignData {
  const parsed = designDataSchema.parse(data ?? {});
  if (!advertisingRestricted) return parsed;

  const { promo: _promo, validUntil: _validUntil, ...safe } = parsed;
  return designDataSchema.parse({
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
