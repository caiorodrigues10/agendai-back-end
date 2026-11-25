/** Pele NAIL_STUDIO — Unhas, acabamento e pequenos detalhes. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const NAIL_STUDIO_SKIN: SegmentSkinWithHeroIcon = {
  segment: "NAIL_STUDIO",
  palettes: [
    { id: "ameixa", label: "Ameixa", bg: "#281622", panel: "#281622", accent: "#E797B5", text: "#FFF1F6", muted: "#CDAEBB" },
    { id: "nude", label: "Nude suave", bg: "#F2E4DA", panel: "#F2E4DA", accent: "#A53F5C", text: "#2D1D20", muted: "#705C59" },
    { id: "menta", label: "Menta fresca", bg: "#172A25", panel: "#172A25", accent: "#6DCCAA", text: "#EFFAF5", muted: "#A6C4B8" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["hand", "brush", "gem", "sparkles", "flower-2", "clock", "calendar-days", "gift"],
  heroIcon: "hand",
  photoFallback: "nail-studio-a",
  vocabulary: {
    headline: "Unhas perfeitas, sem enrolação",
    highlight: "alongamento eiegelização",
    tagline: "Acabamento cuidadoso e cores que combinam com o seu estilo.",
    cta: "Reserve seu horário",
  },
};
