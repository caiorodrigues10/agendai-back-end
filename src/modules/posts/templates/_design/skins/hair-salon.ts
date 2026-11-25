/** Pele HAIR_SALON — Elegância, cor e cuidado dos fios. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const HAIR_SALON_SKIN: SegmentSkinWithHeroIcon = {
  segment: "HAIR_SALON",
  palettes: [
    { id: "carbono", label: "Carbono dourado", bg: "#17141A", panel: "#17141A", accent: "#D6A85F", text: "#FFF8F0", muted: "#C2B5C3" },
    { id: "rose", label: "Rosé editorial", bg: "#4A1F31", panel: "#4A1F31", accent: "#F3B6C8", text: "#FFF3F7", muted: "#E3BBCB" },
    { id: "marfim", label: "Marfim suave", bg: "#F7F1EA", panel: "#F7F1EA", accent: "#9A415D", text: "#291F24", muted: "#6A5960" },
  ],
  preferredFontPair: "playfair-poppins",
  icons: ["scissors", "brush", "wind", "sparkles", "calendar-days", "clock", "gift", "map-pin"],
  heroIcon: "scissors",
  photoFallback: "hair-salon-a",
  vocabulary: {
    headline: "Cabelos que realçam você",
    highlight: "corte e coloração",
    tagline: "Cuidados personalizados do primeiro penteado à finalização.",
    cta: "Reserve sua cadeira",
  },
};
