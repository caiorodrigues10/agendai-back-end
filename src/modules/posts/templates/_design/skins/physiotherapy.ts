/** Pele PHYSIOTHERAPY — Movimento, recuperação e saúde. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const PHYSIOTHERAPY_SKIN: SegmentSkinWithHeroIcon = {
  segment: "PHYSIOTHERAPY",
  palettes: [
    { id: "navy", label: "Azul movimento", bg: "#13212B", panel: "#13212B", accent: "#57C4D9", text: "#F3FAFD", muted: "#B2C5CF" },
    { id: "claro", label: "Claro clínico", bg: "#EAF2F2", panel: "#EAF2F2", accent: "#176B78", text: "#1E292B", muted: "#5D6B6C" },
    { id: "verde", label: "Verde vitalidade", bg: "#172D26", panel: "#172D26", accent: "#62C59A", text: "#EFF9F4", muted: "#AAC4B8" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["activity", "heart-pulse", "stethoscope", "bone", "scale", "hand", "calendar-days", "map-pin"],
  heroIcon: "activity",
  photoFallback: "physiotherapy-a",
  vocabulary: {
    headline: "Movimento que transforma",
    highlight: "fisioterapia sob medida",
    tagline: "Acompanhamento individual para recuperar o movimento e o bem-estar.",
    cta: "Agende sua avaliação",
  },
};
