/** Pele PETSHOP — Cuidado, carinho e bem-estar dos pets. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const PETSHOP_SKIN: SegmentSkinWithHeroIcon = {
  segment: "PETSHOP",
  palettes: [
    { id: "caramelo", label: "Caramelo acolhedor", bg: "#382317", panel: "#382317", accent: "#F2A65A", text: "#FFF6EA", muted: "#D8BCA0" },
    { id: "azul", label: "Azul sereno", bg: "#172A3A", panel: "#172A3A", accent: "#6CB8D8", text: "#F2F8FF", muted: "#ACC1D3" },
    { id: "rosa", label: "Rosado acolhedor", bg: "#40202B", panel: "#40202B", accent: "#EC8FAC", text: "#FFF2F6", muted: "#D8B4C0" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["paw-print", "dog", "cat", "bone", "heart", "calendar-days", "gift", "map-pin"],
  heroIcon: "paw-print",
  photoFallback: "petshop-a",
  vocabulary: {
    headline: "Seu pet merece o melhor cuidado",
    highlight: "banho e tosa",
    tagline: "Atendimento carinhoso para cães e gatos ficarem lindos e felizes.",
    cta: "Agende para o seu pet",
  },
};
