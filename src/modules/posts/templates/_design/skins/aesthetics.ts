/** Pele AESTHETICS — Estética, harmonização e cuidado personalizado. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const AESTHETICS_SKIN: SegmentSkinWithHeroIcon = {
  segment: "AESTHETICS",
  palettes: [
    { id: "grafite", label: "Grafite clínico", bg: "#17191D", panel: "#17191D", accent: "#69D0C7", text: "#F7F7F8", muted: "#B7BBC3" },
    { id: "off-white", label: "Off-white suave", bg: "#F4F2EE", panel: "#F4F2EE", accent: "#9B4861", text: "#242326", muted: "#69666A" },
    { id: "vinho", label: "Vinho elegante", bg: "#351621", panel: "#351621", accent: "#E58DAB", text: "#FFF2F6", muted: "#D2AAB8" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["sparkles", "droplet", "flower-2", "heart", "leaf", "syringe", "clock", "calendar-days"],
  heroIcon: "sparkles",
  photoFallback: "aesthetics-a",
  vocabulary: {
    headline: "Sua pele no seu melhor momento",
    highlight: "procedimentos sob medida",
    tagline: "Avaliação cuidadosa para resultados naturais e adequados a você.",
    cta: "Agende uma avaliação",
  },
};
