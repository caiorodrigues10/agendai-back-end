/** Pele PHOTO_STUDIO — Ensaios, memórias e histórias em imagens. */
import type { IconName } from "../primitives/icons";
import type { SegmentSkin } from "../skins";

type SegmentSkinWithHeroIcon = SegmentSkin & { heroIcon: IconName };

export const PHOTO_STUDIO_SKIN: SegmentSkinWithHeroIcon = {
  segment: "PHOTO_STUDIO",
  palettes: [
    { id: "preto", label: "Preto estúdio", bg: "#151515", panel: "#151515", accent: "#F0C94A", text: "#FAFAFA", muted: "#BDBDBD" },
    { id: "gelo", label: "Gelo moderno", bg: "#EEF1F3", panel: "#EEF1F3", accent: "#3B82C4", text: "#202326", muted: "#61686E" },
    { id: "vinho", label: "Vinho editorial", bg: "#321C24", panel: "#321C24", accent: "#E58AAB", text: "#FFF3F7", muted: "#D4B3BD" },
  ],
  preferredFontPair: "bebas-oswald",
  icons: ["camera", "aperture", "sparkles", "clock", "map-pin", "calendar-days", "gift", "heart"],
  heroIcon: "camera",
  photoFallback: "photo-studio-a",
  vocabulary: {
    headline: "Fotografias que contam sua história",
    highlight: "ensaios e registros",
    tagline: "Imagens autênticas para preservar momentos especiais e criar registros cheios de beleza.",
    cta: "Agende seu ensaio",
  },
};
