/** Visual escolhido no cadastro de cabeleireiro e manicure. Espelha o front (features/appearance/feminine.ts). */
const PALETTES = [
  { key: 'fem-rose', label: 'Rosé',
    light: { accentColor: '#B03060', backgroundColor: '#FFF5F8', surfaceColor: '#FFFFFF', textColor: '#3A1F2B', textMutedColor: '#7A5563' },
    dark: { accentColor: '#F48FB1', backgroundColor: '#1C1116', surfaceColor: '#291A21', textColor: '#FDEEF3', textMutedColor: '#C9A3B1' } },
  { key: 'fem-lavanda', label: 'Lavanda',
    light: { accentColor: '#6D4AA8', backgroundColor: '#F8F5FD', surfaceColor: '#FFFFFF', textColor: '#2A2140', textMutedColor: '#655A7C' },
    dark: { accentColor: '#C3A6F0', backgroundColor: '#141019', surfaceColor: '#201929', textColor: '#F3EEFC', textMutedColor: '#B4A8C9' } },
  { key: 'fem-pessego', label: 'Pêssego',
    light: { accentColor: '#A8481F', backgroundColor: '#FFF7F2', surfaceColor: '#FFFFFF', textColor: '#3D241A', textMutedColor: '#7C5A4C' },
    dark: { accentColor: '#FFAB88', backgroundColor: '#1B120E', surfaceColor: '#281B15', textColor: '#FDF0EA', textMutedColor: '#C9AB9E' } },
  { key: 'fem-vinho', label: 'Vinho',
    light: { accentColor: '#8E2345', backgroundColor: '#FBF4F5', surfaceColor: '#FFFFFF', textColor: '#35151F', textMutedColor: '#74515B' },
    dark: { accentColor: '#E88BA4', backgroundColor: '#190D11', surfaceColor: '#26151B', textColor: '#FBECEF', textMutedColor: '#C39BA5' } },
]as const;

export const THEME_PRESET_KEYS = ["fem-rose", "fem-lavanda", "fem-pessego", "fem-vinho", "padrao"] as const;

/** Linha do tema a criar junto com o salão; null quando o ramo não usa este visual. */
export function signupTheme(segment: string, preset?: string) {
  if (!preset || (segment !== "HAIR_SALON" && segment !== "NAIL_STUDIO")) return null;
  const palette = PALETTES.find((p) => p.key === preset);
  // "padrao" fica registrado para o painel não aplicar o Rosé.
  if (!palette) return { presetKey: "padrao" };
  return { presetKey: palette.key, ...palette.dark, radiusStyle: "pill", lightColors: { ...palette.light }, darkColors: { ...palette.dark } };
}
