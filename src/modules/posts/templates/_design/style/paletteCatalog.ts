/**
 * Paletas do sistema de estilo rico — 23 segmentos × 3 modos.
 *
 * São tokens novos: `skin.palettes` continua intacto e é a única fonte dos
 * 230 designs legados. Os ids `style-light`, `style-dark` e `style-vibrant`
 * ficam fora do espaço de ids legado para evitar reclassificação.
 */
import type { DesignSegment } from "../spec";

export const STYLE_PALETTE_MODES = ["light", "dark", "vibrant"] as const;
export type StylePaletteMode = (typeof STYLE_PALETTE_MODES)[number];

export type StylePalette = {
  id: `style-${StylePaletteMode}`;
  mode: StylePaletteMode;
  label: string;
  bg: string;
  /** No briefing, o painel coincide com o fundo. */
  panel: string;
  accent: string;
  text: string;
  muted: string;
};

function palette(
  mode: StylePaletteMode,
  label: string,
  bg: string,
  accent: string,
  text: string,
  muted: string,
): StylePalette {
  return {
    id: `style-${mode}`,
    mode,
    label,
    bg,
    panel: bg,
    accent,
    text,
    muted,
  };
}

export const STYLE_PALETTE_CATALOG = {
  BARBERSHOP: {
    light: palette("light", "Marfim editorial", "#F4EFE6", "#8A5A2B", "#221B12", "#6F6455"),
    dark: palette("dark", "Grafite neon", "#0E1116", "#3DDC97", "#EAF2FF", "#8B97A7"),
    vibrant: palette("vibrant", "Dourado escuro", "#171208", "#F59E0B", "#FDF6E3", "#B8AC93"),
  },
  HAIR_SALON: {
    light: palette("light", "Marfim suave", "#F7F1EA", "#9A415D", "#291F24", "#6A5960"),
    dark: palette("dark", "Carbono dourado", "#17141A", "#D6A85F", "#FFF8F0", "#C2B5C3"),
    vibrant: palette("vibrant", "Rosé editorial", "#4A1F31", "#F3B6C8", "#FFF3F7", "#E3BBCB"),
  },
  BEAUTY_STUDIO: {
    light: palette("light", "Champanhe", "#F4E9DF", "#A64B66", "#2B211F", "#705E58"),
    dark: palette("dark", "Rosé noturno", "#26131F", "#E89AB4", "#FFF4F8", "#D2AEBB"),
    vibrant: palette("vibrant", "Sálvia suave", "#1F3029", "#83C9A9", "#F2F8F1", "#ABC2B4"),
  },
  NAIL_STUDIO: {
    light: palette("light", "Nude suave", "#F2E4DA", "#A53F5C", "#2D1D20", "#705C59"),
    dark: palette("dark", "Ameixa", "#281622", "#E797B5", "#FFF1F6", "#CDAEBB"),
    vibrant: palette("vibrant", "Menta fresca", "#172A25", "#6DCCAA", "#EFFAF5", "#A6C4B8"),
  },
  LASH_BROW_STUDIO: {
    light: palette("light", "Areia sofisticada", "#F5EEE5", "#7656A6", "#2A2220", "#6C5D57"),
    dark: palette("dark", "Meia-noite violeta", "#131B2D", "#B69CFF", "#F5F7FF", "#B8C3D8"),
    vibrant: palette("vibrant", "Rosé delicado", "#3A1E2B", "#F0AFC8", "#FFF1F6", "#D7B7C3"),
  },
  AESTHETICS: {
    light: palette("light", "Off-white suave", "#F4F2EE", "#9B4861", "#242326", "#69666A"),
    dark: palette("dark", "Grafite clínico", "#17191D", "#69D0C7", "#F7F7F8", "#B7BBC3"),
    vibrant: palette("vibrant", "Vinho elegante", "#351621", "#E58DAB", "#FFF2F6", "#D2AAB8"),
  },
  SPA: {
    light: palette("light", "Areia relaxante", "#EFE5D6", "#356A57", "#29251F", "#6D6253"),
    dark: palette("dark", "Floresta serena", "#122820", "#86C9A6", "#F0F8F2", "#A9C4B6"),
    vibrant: palette("vibrant", "Índigo profundo", "#1D263B", "#9DB4E8", "#F3F6FF", "#B6C1D8"),
  },
  PETSHOP: {
    light: palette("light", "CremePET", "#FFF3E6", "#B84A27", "#2B211C", "#6E5D51"),
    dark: palette("dark", "Azul sereno", "#172A3A", "#6CB8D8", "#F2F8FF", "#ACC1D3"),
    vibrant: palette("vibrant", "Rosado acolhedor", "#40202B", "#EC8FAC", "#FFF2F6", "#D8B4C0"),
  },
  MAKEUP_STUDIO: {
    light: palette("light", "Porcelana", "#F2EAE5", "#9B415B", "#2B2022", "#705C60"),
    dark: palette("dark", "Preto e dourado", "#17120E", "#E9B44C", "#FFF8EE", "#C5B5A5"),
    vibrant: palette("vibrant", "Rosa intenso", "#3B1F2A", "#F0A7BE", "#FFF2F7", "#D9B5C1"),
  },
  PHYSIOTHERAPY: {
    light: palette("light", "Claro clínico", "#EAF2F2", "#176B78", "#1E292B", "#5D6B6C"),
    dark: palette("dark", "Azul movimento", "#13212B", "#57C4D9", "#F3FAFD", "#B2C5CF"),
    vibrant: palette("vibrant", "Verde vitalidade", "#172D26", "#62C59A", "#EFF9F4", "#AAC4B8"),
  },
  NUTRITION: {
    light: palette("light", "Creme natural", "#F3EDE0", "#426F38", "#29251E", "#6D6354"),
    dark: palette("dark", "Verde essencial", "#14261F", "#71D09E", "#F2FAF5", "#A9C4B5"),
    vibrant: palette("vibrant", "Laranja vibrante", "#3A2118", "#F09A54", "#FFF3EA", "#D8BBA8"),
  },
  PSYCHOTHERAPY: {
    light: palette("light", "Creme acolhedor", "#F1EDE8", "#6C5F91", "#292624", "#6B625D"),
    dark: palette("dark", "Azul sereno", "#1B2730", "#85C4D9", "#F2F7FA", "#B5C2CB"),
    vibrant: palette("vibrant", "Lavanda suave", "#2C243A", "#B6A1E8", "#F8F4FF", "#C5B9D7"),
  },
  VETERINARY: {
    light: palette("light", "Creme acolhedor", "#F0EDE5", "#34745E", "#262521", "#68635B"),
    dark: palette("dark", "Clínica verde", "#123027", "#5BC694", "#EFF9F4", "#AAC8BA"),
    vibrant: palette("vibrant", "Azul clínico", "#162938", "#66B9D8", "#F0F8FC", "#ADC2CF"),
  },
  CAR_WASH: {
    light: palette("light", "Prata limpa", "#E8ECEF", "#0F6688", "#20272C", "#5E6970"),
    dark: palette("dark", "Azul profundo", "#102433", "#4BC4E8", "#EFF9FF", "#ACC3D1"),
    vibrant: palette("vibrant", "Grafite brilho", "#171B1E", "#6AD3E6", "#F1F6F8", "#B4BDC2"),
  },
  AUTO_REPAIR: {
    light: palette("light", "Prata oficina", "#EEF1F3", "#B33A2B", "#202326", "#5F676D"),
    dark: palette("dark", "Grafite oficina", "#17191C", "#F2B84B", "#F4F5F6", "#B6BBC0"),
    vibrant: palette("vibrant", "Vermelho mecânico", "#35171A", "#F26B6B", "#FFF0F1", "#D7AFB3"),
  },
  PHOTO_STUDIO: {
    light: palette("light", "Gelo moderno", "#EEF1F3", "#2F6FA8", "#202326", "#61686E"),
    dark: palette("dark", "Preto estúdio", "#151515", "#F0C94A", "#FAFAFA", "#BDBDBD"),
    vibrant: palette("vibrant", "Vinho editorial", "#321C24", "#E58AAB", "#FFF3F7", "#D4B3BD"),
  },
  TATTOO_PIERCING: {
    light: palette("light", "Papel quente", "#F2EAE4", "#9B3340", "#29201E", "#695C57"),
    dark: palette("dark", "Preto tinta", "#151515", "#E65050", "#F6F4F1", "#BDB8B2"),
    vibrant: palette("vibrant", "Couro quente", "#4A2C23", "#E67F5A", "#FFF2EA", "#D8B7A7"),
  },
  COACHING: {
    light: palette("light", "Claro energia", "#EEE9E1", "#A94925", "#292722", "#6C645A"),
    dark: palette("dark", "Grafite meta", "#171A1E", "#F2B544", "#F5F7F8", "#B9C0C6"),
    vibrant: palette("vibrant", "Azul evolução", "#14263A", "#5CB9EA", "#EFF7FF", "#AFC4D8"),
  },
  PRIVATE_CLASSES: {
    light: palette("light", "Creme acolhedor", "#F1EDE4", "#8A4F68", "#292722", "#6C645A"),
    dark: palette("dark", "Azul aprendizado", "#17243A", "#6EA8F0", "#F1F6FF", "#B5C3D9"),
    vibrant: palette("vibrant", "Verde progresso", "#193027", "#68C493", "#F1FAF4", "#AEC7B8"),
  },
  TECH_SUPPORT: {
    light: palette("light", "Claro limpo", "#EAF1F5", "#236C91", "#1F2930", "#5F6C74"),
    dark: palette("dark", "Grafite técnico", "#10161D", "#53B8E6", "#EFF6FC", "#ABB8C4"),
    vibrant: palette("vibrant", "Neon digital", "#17201F", "#4ED59D", "#F0FFF8", "#AAC8BC"),
  },
  HOME_SERVICES: {
    light: palette("light", "Areia acolhedora", "#EFE8DE", "#2F6B68", "#2B2722", "#6D6256"),
    dark: palette("dark", "Azul calmo", "#172A37", "#5BB7D3", "#F0F8FC", "#AFC3CE"),
    vibrant: palette("vibrant", "Verde casa", "#1A3028", "#69C895", "#EFF9F3", "#AAC6B8"),
  },
  LAW_FIRM: {
    light: palette("light", "Pergaminho", "#F0E9DA", "#73552C", "#28231B", "#6B6151"),
    dark: palette("dark", "Azul marinho", "#111E33", "#D4AF68", "#F1F6FF", "#B3C1D7"),
    vibrant: palette("vibrant", "Vinho sóbrio", "#321720", "#D4A968", "#FFF1F4", "#D1ABB5"),
  },
  OTHER: {
    light: palette("light", "Marfim", "#F6F3EC", "#1F6F5C", "#20242A", "#626A73"),
    dark: palette("dark", "Grafite", "#14181C", "#4F8CFF", "#F5F7FA", "#9AA5B1"),
    vibrant: palette("vibrant", "Vinho", "#2A1216", "#E8B4C0", "#FBEFF1", "#C9A9AE"),
  },
} as const satisfies Record<DesignSegment, Record<StylePaletteMode, StylePalette>>;

export function getStylePalette(
  segment: DesignSegment,
  mode: StylePaletteMode,
): StylePalette {
  return STYLE_PALETTE_CATALOG[segment][mode];
}
