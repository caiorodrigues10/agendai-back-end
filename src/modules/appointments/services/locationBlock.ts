const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Bloco "endereço + link do Google Maps" das mensagens ao cliente.
 * O link busca pelo endereço em texto: as coordenadas do salão podem vir só da
 * cidade e levariam o cliente ao lugar errado. Sem endereço, o bloco é vazio.
 */
export function buildLocationBlock(address?: string | null, city?: string | null): string {
  const street = address?.replace(/\s+/g, " ").trim();
  if (!street) return "";

  const town = city?.trim();
  const full = town && !normalize(street).includes(normalize(town)) ? `${street}, ${town}` : street;
  const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(full)}`;

  return `\n\n📍 Endereço: ${full}\n🗺️ Ver no mapa: ${url}`;
}
