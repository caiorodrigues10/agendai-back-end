/** Pele COACHING — Metas, evolução e acompanhamento. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const COACHING_SKIN: SegmentSkinWithHeroIcon = {
  segment: "COACHING",
  palettes: [
    { id: "grafite", label: "Grafite meta", bg: "#171A1E", panel: "#171A1E", accent: "#F2B544", text: "#F5F7F8", muted: "#B9C0C6" },
    { id: "azul", label: "Azul evolução", bg: "#14263A", panel: "#14263A", accent: "#5CB9EA", text: "#EFF7FF", muted: "#AFC4D8" },
    { id: "claro", label: "Claro energia", bg: "#EEE9E1", panel: "#EEE9E1", accent: "#C65C32", text: "#292722", muted: "#6C645A" },
  ],
  preferredFontPair: "bebas-oswald",
  icons: ["target", "trophy", "users", "flag", "heart", "clock", "calendar-days", "badge-percent"],
  heroIcon: "target",
  photoFallback: "coaching-a",
  vocabulary: {
    headline: "Seu potencial tem plano",
    highlight: "meta e acompanhamento",
    tagline: "Estratégia personalizada para transformar objetivos em próximos passos.",
    cta: "Comece hoje",
  },
};
