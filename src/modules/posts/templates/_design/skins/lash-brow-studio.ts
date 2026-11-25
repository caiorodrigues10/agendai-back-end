/** Pele LASH_BROW_STUDIO — Cílios e sobrancelhas com precisão. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const LASH_BROW_STUDIO_SKIN: SegmentSkinWithHeroIcon = {
  segment: "LASH_BROW_STUDIO",
  palettes: [
    { id: "meia-noite", label: "Meia-noite violeta", bg: "#131B2D", panel: "#131B2D", accent: "#B69CFF", text: "#F5F7FF", muted: "#B8C3D8" },
    { id: "rose", label: "Rosé delicado", bg: "#3A1E2B", panel: "#3A1E2B", accent: "#F0AFC8", text: "#FFF1F6", muted: "#D7B7C3" },
    { id: "areia", label: "Areia sofisticada", bg: "#F5EEE5", panel: "#F5EEE5", accent: "#7656A6", text: "#2A2220", muted: "#6C5D57" },
  ],
  preferredFontPair: "playfair-poppins",
  icons: ["eye", "brush", "sparkles", "heart", "clock", "calendar-days", "gift", "map-pin"],
  heroIcon: "eye",
  photoFallback: "lash-brow-studio-a",
  vocabulary: {
    headline: "Olhos que marcam presença",
    highlight: "design de cílios e sobrancelhas",
    tagline: "Design personalizado para valorizar seu olhar com naturalidade.",
    cta: "Agende seu horário",
  },
};
