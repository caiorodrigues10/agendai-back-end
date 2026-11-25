/** Pele LAW_FIRM — Advocacia, direito e orientação confiável. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const LAW_FIRM_SKIN: SegmentSkinWithHeroIcon = {
  segment: "LAW_FIRM",
  palettes: [
    { id: "azul-marinho", label: "Azul marinho", bg: "#111E33", panel: "#111E33", accent: "#D4AF68", text: "#F1F6FF", muted: "#B3C1D7" },
    { id: "parchment", label: "Pergaminho", bg: "#F0E9DA", panel: "#F0E9DA", accent: "#73552C", text: "#28231B", muted: "#6B6151" },
    { id: "vinho", label: "Vinho sóbrio", bg: "#321720", panel: "#321720", accent: "#D4A968", text: "#FFF1F4", muted: "#D1ABB5" },
  ],
  preferredFontPair: "playfair-poppins",
  icons: ["landmark", "gavel", "scale", "book-open", "calendar-days", "map-pin", "clock", "users"],
  heroIcon: "landmark",
  photoFallback: "law-firm-a",
  vocabulary: {
    headline: "Direito com clareza e confiança",
    highlight: "atendimento especializado",
    tagline: "Orientação próxima para ajudar você a tomar decisões com segurança.",
    cta: "Fale com nossa equipe",
  },
};
