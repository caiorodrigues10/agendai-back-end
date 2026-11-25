/** Pele VETERINARY — Saúde e cuidado para cães e gatos. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const VETERINARY_SKIN: SegmentSkinWithHeroIcon = {
  segment: "VETERINARY",
  palettes: [
    { id: "clinica", label: "Clínica verde", bg: "#123027", panel: "#123027", accent: "#5BC694", text: "#EFF9F4", muted: "#AAC8BA" },
    { id: "azul", label: "Azul clínico", bg: "#162938", panel: "#162938", accent: "#66B9D8", text: "#F0F8FC", muted: "#ADC2CF" },
    { id: "creme", label: "Creme acolhedor", bg: "#F0EDE5", panel: "#F0EDE5", accent: "#34745E", text: "#262521", muted: "#68635B" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["stethoscope", "paw-print", "dog", "cat", "syringe", "bone", "calendar-days", "heart-pulse"],
  heroIcon: "stethoscope",
  photoFallback: "veterinary-a",
  vocabulary: {
    headline: "Cuidado que acolhe seu pet",
    highlight: "consulta e vacinação",
    tagline: "Atendimento atento para cuidar da saúde e da qualidade de vida do seu pet.",
    cta: "Agende uma consulta",
  },
};
