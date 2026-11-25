/** Pele CAR_WASH — Lavagem, brilho e cuidado automotivo. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const CAR_WASH_SKIN: SegmentSkinWithHeroIcon = {
  segment: "CAR_WASH",
  palettes: [
    { id: "azul-profundo", label: "Azul profundo", bg: "#102433", panel: "#102433", accent: "#4BC4E8", text: "#EFF9FF", muted: "#ACC3D1" },
    { id: "prata", label: "Prata limpa", bg: "#E8ECEF", panel: "#E8ECEF", accent: "#137AA1", text: "#20272C", muted: "#5E6970" },
    { id: "grafite", label: "Grafite brilho", bg: "#171B1E", panel: "#171B1E", accent: "#6AD3E6", text: "#F1F6F8", muted: "#B4BDC2" },
  ],
  preferredFontPair: "bebas-oswald",
  icons: ["car", "droplet", "droplets", "sparkles", "clock", "map-pin", "calendar-days", "gift"],
  heroIcon: "car",
  photoFallback: "car-wash-a",
  vocabulary: {
    headline: "Seu carro novo, de novo",
    highlight: "lavagem completa",
    tagline: "Cuidado detalhado para deixar seu veículo limpo, protegido e brilhante.",
    cta: "Agende seu serviço",
  },
};
