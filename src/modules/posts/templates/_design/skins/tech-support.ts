/** Pele TECH_SUPPORT — Tecnologia, suporte e solução de problemas. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const TECH_SUPPORT_SKIN: SegmentSkinWithHeroIcon = {
  segment: "TECH_SUPPORT",
  palettes: [
    { id: "dark", label: "Grafite técnico", bg: "#10161D", panel: "#10161D", accent: "#53B8E6", text: "#EFF6FC", muted: "#ABB8C4" },
    { id: "claro", label: "Claro limpo", bg: "#EAF1F5", panel: "#EAF1F5", accent: "#236C91", text: "#1F2930", muted: "#5F6C74" },
    { id: "neon", label: "Neon digital", bg: "#17201F", panel: "#17201F", accent: "#4ED59D", text: "#F0FFF8", muted: "#AAC8BC" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["cpu", "monitor", "plug", "wifi", "wrench", "clock", "map-pin", "calendar-days"],
  heroIcon: "cpu",
  photoFallback: "tech-support-a",
  vocabulary: {
    headline: "Tecnologia sem dor de cabeça",
    highlight: "suporte rápido",
    tagline: "Ajuda técnica clara para manter seus dispositivos e serviços funcionando.",
    cta: "Chame o suporte",
  },
};
