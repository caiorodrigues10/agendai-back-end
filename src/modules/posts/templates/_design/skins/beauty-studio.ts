/** Pele BEAUTY_STUDIO — Beleza, bem-estar e autocuidado. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const BEAUTY_STUDIO_SKIN: SegmentSkinWithHeroIcon = {
  segment: "BEAUTY_STUDIO",
  palettes: [
    { id: "rose-noite", label: "Rosé noturno", bg: "#26131F", panel: "#26131F", accent: "#E89AB4", text: "#FFF4F8", muted: "#D2AEBB" },
    { id: "champanhe", label: "Champanhe", bg: "#F4E9DF", panel: "#F4E9DF", accent: "#A64B66", text: "#2B211F", muted: "#705E58" },
    { id: "sage", label: "Sálvia suave", bg: "#1F3029", panel: "#1F3029", accent: "#83C9A9", text: "#F2F8F1", muted: "#ABC2B4" },
  ],
  preferredFontPair: "dmserif-poppins",
  icons: ["sparkles", "brush", "flower-2", "heart", "clock", "calendar-days", "gift", "map-pin"],
  heroIcon: "sparkles",
  photoFallback: "beauty-studio-a",
  vocabulary: {
    headline: "Beleza que parece com você",
    highlight: "maquiagem e cuidados com a pele",
    tagline: "Rituais de cuidado para realçar sua beleza todos os dias.",
    cta: "Agende sua sessão",
  },
};
