/** Pele OTHER — Direção neutra para negócios de outros segmentos. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const OTHER_SKIN: SegmentSkinWithHeroIcon = {
  segment: "OTHER",
  palettes: [
    { id: "grafite", label: "Grafite", bg: "#14181C", panel: "#14181C", accent: "#4F8CFF", text: "#F5F7FA", muted: "#9AA5B1" },
    { id: "marfim", label: "Marfim", bg: "#F6F3EC", panel: "#F6F3EC", accent: "#1F6F5C", text: "#20242A", muted: "#626A73" },
    { id: "vinho", label: "Vinho", bg: "#2A1216", panel: "#2A1216", accent: "#E8B4C0", text: "#FBEFF1", muted: "#C9A9AE" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["sparkles", "calendar-days", "map-pin", "gift", "target", "heart-pulse", "camera", "badge-percent"],
  heroIcon: "sparkles",
  photoFallback: "other-a",
  vocabulary: {
    headline: "Seu negócio, do seu jeito",
    highlight: "agende agora",
    tagline: "Escolha o melhor dia e horário para atender seus clientes.",
    cta: "Agendar agora",
  },
};
