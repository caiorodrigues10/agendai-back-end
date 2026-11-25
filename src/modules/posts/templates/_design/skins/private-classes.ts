/** Pele PRIVATE_CLASSES — Aulas particulares e aprendizado personalizado. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const PRIVATE_CLASSES_SKIN: SegmentSkinWithHeroIcon = {
  segment: "PRIVATE_CLASSES",
  palettes: [
    { id: "azul", label: "Azul aprendizado", bg: "#17243A", panel: "#17243A", accent: "#6EA8F0", text: "#F1F6FF", muted: "#B5C3D9" },
    { id: "creme", label: "Creme acolhedor", bg: "#F1EDE4", panel: "#F1EDE4", accent: "#8A4F68", text: "#292722", muted: "#6C645A" },
    { id: "verde", label: "Verde progresso", bg: "#193027", panel: "#193027", accent: "#68C493", text: "#F1FAF4", muted: "#AEC7B8" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["graduation-cap", "book-open", "users", "calendar-days", "clock", "map-pin", "heart", "gift"],
  heroIcon: "graduation-cap",
  photoFallback: "private-classes-a",
  vocabulary: {
    headline: "Aprenda no seu ritmo",
    highlight: "aulas particulares",
    tagline: "Acompanhamento individual para entender melhor, praticar e avançar.",
    cta: "Agende sua aula",
  },
};
