/** Pele NUTRITION — Alimentação, equilíbrio e hábitos saudáveis. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const NUTRITION_SKIN: SegmentSkinWithHeroIcon = {
  segment: "NUTRITION",
  palettes: [
    { id: "verde", label: "Verde essencial", bg: "#14261F", panel: "#14261F", accent: "#71D09E", text: "#F2FAF5", muted: "#A9C4B5" },
    { id: "creme", label: "Creme natural", bg: "#F3EDE0", panel: "#F3EDE0", accent: "#4F7E42", text: "#29251E", muted: "#6D6354" },
    { id: "laranja", label: "Laranja vibrante", bg: "#3A2118", panel: "#3A2118", accent: "#F09A54", text: "#FFF3EA", muted: "#D8BBA8" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["salad", "apple", "scale", "utensils", "leaf", "droplet", "calendar-days", "target"],
  heroIcon: "salad",
  photoFallback: "nutrition-a",
  vocabulary: {
    headline: "Alimentação que combina com você",
    highlight: "consultoria nutricional",
    tagline: "Planos realistas para cuidar da saúde e aproveitar melhor cada refeição.",
    cta: "Agende sua consulta",
  },
};
