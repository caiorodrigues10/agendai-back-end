/** Context comes from the authenticated establishment, never from generated copy. */
export interface PostBusinessContext {
  businessSegment?: string | null;
  targetAudience?: string | null;
}
export function postAudience(context: PostBusinessContext) {
  const segment = context.businessSegment;
  const category = segment === 'BARBERSHOP' ? 'barbearia'
    : segment === 'HAIR_SALON' ? 'salao'
    : ['BEAUTY_STUDIO', 'NAIL_STUDIO', 'AESTHETICS', 'LASH_BROW_STUDIO', 'SPA', 'MAKEUP_STUDIO'].includes(segment ?? '') ? 'beleza' : 'outros';
  const label = category === 'barbearia' ? 'Barbearias' : category === 'salao' ? 'Salões' : category === 'beleza' ? 'Beleza e estética' : 'Outros serviços';
  const stock = category === 'barbearia' ? 'barber' : category === 'salao' ? 'salon' : category === 'beleza' ? 'beauty' : undefined;
  return { category, label, stock, audience: context.targetAudience ?? 'não informado', segment: segment ?? 'não informado' };
}
