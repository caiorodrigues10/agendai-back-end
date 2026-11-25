/** Pele TATTOO_PIERCING — Arte corporal, tinta e identidade. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const TATTOO_PIERCING_SKIN: SegmentSkinWithHeroIcon = {
  segment: "TATTOO_PIERCING",
  palettes: [
    { id: "tinta", label: "Preto tinta", bg: "#151515", panel: "#151515", accent: "#E65050", text: "#F6F4F1", muted: "#BDB8B2" },
    { id: "couro", label: "Couro quente", bg: "#4A2C23", panel: "#4A2C23", accent: "#E67F5A", text: "#FFF2EA", muted: "#D8B7A7" },
    { id: "noturno", label: "Noturno violeta", bg: "#1C2330", panel: "#1C2330", accent: "#9C8CE8", text: "#F2F5FC", muted: "#B8C3D8" },
  ],
  preferredFontPair: "bebas-oswald",
  icons: ["pen-tool", "brush", "sparkles", "heart", "clock", "calendar-days", "map-pin", "target"],
  heroIcon: "pen-tool",
  photoFallback: "tattoo-piercing-a",
  vocabulary: {
    headline: "Ideias que ficam na pele",
    highlight: "arte autoral",
    tagline: "Designs únicos e atendimento cuidadoso para criar algo que representa você.",
    cta: "Fale com o estúdio",
  },
};
