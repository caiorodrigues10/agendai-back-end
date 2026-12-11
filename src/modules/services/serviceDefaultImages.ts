/** Fotos gratuitas do Pexels para o catálogo inicial de barbearias.
 * Somente serviços padrão recebem essas imagens; fotos enviadas pelo dono prevalecem.
 */
const pexels = (id: number) => `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&w=640`;

export const BARBERSHOP_SERVICE_IMAGES: Record<string, string> = {
  "Corte": pexels(13138585),
  "Barba": pexels(5568412),
  "Corte + barba": pexels(9992818),
  "Sobrancelha": pexels(8558244),
  "Pigmentação de barba": pexels(13810876),
  "Corte degradê": pexels(13138585),
  "Barba terapia": pexels(5568412),
  "Corte infantil": pexels(7697358),
  "Combo completo": pexels(9992818),
};
