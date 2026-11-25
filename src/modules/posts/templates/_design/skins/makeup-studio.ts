/** Pele MAKEUP_STUDIO — Maquiagem, estilo e expressão. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const MAKEUP_STUDIO_SKIN: SegmentSkinWithHeroIcon = {
  segment: "MAKEUP_STUDIO",
  palettes: [
    { id: "black-gold", label: "Preto e dourado", bg: "#17120E", panel: "#17120E", accent: "#E9B44C", text: "#FFF8EE", muted: "#C5B5A5" },
    { id: "blush", label: "Rosa intenso", bg: "#3B1F2A", panel: "#3B1F2A", accent: "#F0A7BE", text: "#FFF2F7", muted: "#D9B5C1" },
    { id: "porcelana", label: "Porcelana", bg: "#F2EAE5", panel: "#F2EAE5", accent: "#9B415B", text: "#2B2022", muted: "#705C60" },
  ],
  preferredFontPair: "playfair-poppins",
  icons: ["palette", "brush", "sparkles", "camera", "heart", "gift", "calendar-days", "map-pin"],
  heroIcon: "palette",
  photoFallback: "makeup-studio-a",
  vocabulary: {
    headline: "Beleza que brilha no seu estilo",
    highlight: "maquiagem para cada ocasião",
    tagline: "Cores e técnicas precisas para transformar seu visual com leveza.",
    cta: "Agende sua produção",
  },
};
