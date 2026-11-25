/** Pele PSYCHOTHERAPY — Acolhimento, escuta e desenvolvimento pessoal. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const PSYCHOTHERAPY_SKIN: SegmentSkinWithHeroIcon = {
  segment: "PSYCHOTHERAPY",
  palettes: [
    { id: "calmaria", label: "Azul sereno", bg: "#1B2730", panel: "#1B2730", accent: "#85C4D9", text: "#F2F7FA", muted: "#B5C2CB" },
    { id: "lavanda", label: "Lavanda suave", bg: "#2C243A", panel: "#2C243A", accent: "#B6A1E8", text: "#F8F4FF", muted: "#C5B9D7" },
    { id: "creme", label: "Creme acolhedor", bg: "#F1EDE8", panel: "#F1EDE8", accent: "#6C5F91", text: "#292624", muted: "#6B625D" },
  ],
  preferredFontPair: "dmserif-poppins",
  icons: ["brain", "heart", "flower-2", "sparkles", "users", "calendar-days", "clock", "target"],
  heroIcon: "brain",
  photoFallback: "psychotherapy-a",
  vocabulary: {
    headline: "Um espaço seguro para você",
    highlight: "acolhimento e terapia",
    tagline: "Escuta sem julgamento para entender o que você vive e encontrar novos caminhos.",
    cta: "Agende seu atendimento",
  },
};
