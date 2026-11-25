/** Pele SPA — Pausa, massagem e bem-estar. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const SPA_SKIN: SegmentSkinWithHeroIcon = {
  segment: "SPA",
  palettes: [
    { id: "forest", label: "Floresta serena", bg: "#122820", panel: "#122820", accent: "#86C9A6", text: "#F0F8F2", muted: "#A9C4B6" },
    { id: "sand", label: "Areia relaxante", bg: "#EFE5D6", panel: "#EFE5D6", accent: "#3F7862", text: "#29251F", muted: "#6D6253" },
    { id: "indigo", label: "Índigo profundo", bg: "#1D263B", panel: "#1D263B", accent: "#9DB4E8", text: "#F3F6FF", muted: "#B6C1D8" },
  ],
  preferredFontPair: "dmserif-poppins",
  icons: ["flower-2", "droplet", "droplets", "leaf", "sun", "wind", "heart", "clock"],
  heroIcon: "flower-2",
  photoFallback: "spa-a",
  vocabulary: {
    headline: "Pausa para cuidar de você",
    highlight: "massagem e bem-estar",
    tagline: "Experiências relaxantes para desacelerar e recuperar as energias.",
    cta: "Reserve sua sessão",
  },
};
