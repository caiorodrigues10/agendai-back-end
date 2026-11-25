/** Pele HOME_SERVICES — Serviços com praticidade no conforto da sua casa. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const HOME_SERVICES_SKIN: SegmentSkinWithHeroIcon = {
  segment: "HOME_SERVICES",
  palettes: [
    { id: "azul", label: "Azul calmo", bg: "#172A37", panel: "#172A37", accent: "#5BB7D3", text: "#F0F8FC", muted: "#AFC3CE" },
    { id: "sand", label: "Areia acolhedora", bg: "#EFE8DE", panel: "#EFE8DE", accent: "#397B78", text: "#2B2722", muted: "#6D6256" },
    { id: "verde", label: "Verde casa", bg: "#1A3028", panel: "#1A3028", accent: "#69C895", text: "#EFF9F3", muted: "#AAC6B8" },
  ],
  preferredFontPair: "montserrat-inter",
  icons: ["house", "hand", "wrench", "calendar-days", "clock", "map-pin", "gift", "heart"],
  heroIcon: "house",
  photoFallback: "home-services-a",
  vocabulary: {
    headline: "Cuidado que vem até você",
    highlight: "serviço em casa",
    tagline: "Profissionais atenciosos para deixar sua rotina mais prática e confortável.",
    cta: "Agende em casa",
  },
};
