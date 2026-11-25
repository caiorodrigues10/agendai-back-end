/** Pele BARBERSHOP — Ícones, paletas e vocabulário em PT-BR. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const BARBERSHOP_SKIN: SegmentSkinWithHeroIcon = {
  segment: "BARBERSHOP",
  palettes: [
    { id: "dourado", label: "Dourado escuro", bg: "#171208", panel: "#171208", accent: "#F59E0B", text: "#FDF6E3", muted: "#B8AC93" },
    { id: "grafite", label: "Grafite neon", bg: "#0E1116", panel: "#0E1116", accent: "#3DDC97", text: "#EAF2FF", muted: "#8B97A7" },
    { id: "marfim", label: "Marfim editorial", bg: "#F4EFE6", panel: "#F4EFE6", accent: "#8A5A2B", text: "#221B12", muted: "#6F6455" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["scissors", "wrench", "sparkles", "calendar-days", "gift", "map-pin", "badge-percent", "target"],
  heroIcon: "scissors",
  photoFallback: "barbershop-a",
  vocabulary: {
    headline: "Corte e barba com estilo",
    highlight: "horário marcado",
    tagline: "Você sente a diferença na primeira tesourada.",
    cta: "Agende seu horário",
  },
};
