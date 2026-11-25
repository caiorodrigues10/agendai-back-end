/** Pele AUTO_REPAIR — Manutenção, mecânica e confiança. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const AUTO_REPAIR_SKIN: SegmentSkinWithHeroIcon = {
  segment: "AUTO_REPAIR",
  palettes: [
    { id: "grafite", label: "Grafite oficina", bg: "#17191C", panel: "#17191C", accent: "#F2B84B", text: "#F4F5F6", muted: "#B6BBC0" },
    { id: "vermelho", label: "Vermelho mecânico", bg: "#35171A", panel: "#35171A", accent: "#F26B6B", text: "#FFF0F1", muted: "#D7AFB3" },
    { id: "azul", label: "Azul técnico", bg: "#142635", panel: "#142635", accent: "#5AB8E0", text: "#EFF8FF", muted: "#ABC2D1" },
  ],
  preferredFontPair: "bebas-oswald",
  icons: ["wrench", "car", "hammer", "plug", "clock", "calendar-days", "map-pin", "target"],
  heroIcon: "wrench",
  photoFallback: "auto-repair-a",
  vocabulary: {
    headline: "Seu carro pronto para rodar",
    highlight: "manutenção confiável",
    tagline: "Diagnóstico atencioso e serviços de qualidade para cuidar do seu veículo.",
    cta: "Agende seu serviço",
  },
};
