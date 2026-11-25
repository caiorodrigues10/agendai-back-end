/**
 * Primitivas do gerador de designs — todas com `id` estável e suporte a
 * `nudge` (posição/escala do dono). Texto usa `fit.ts`; ícones são paths
 * Lucide (ISC); emoji nunca entram (sanitize no resolve).
 *
 * Variantes `*Node()` (textNode/iconNode) rendem o nó SEM posicionamento —
 * para compor dentro de blocos (services-list, tagline, headline…).
 */
export { text, textNode, type TextOptions } from "./text";
export { shape, line, type ShapeOptions, type LineOptions } from "./shape";
export { badge, type BadgeOptions } from "./badge";
export { icon, iconNode, parseIconMarkup, type IconOptions } from "./icon";
export { price, type PriceOptions } from "./price";
export { logo, type LogoOptions } from "./logo";
export { cta, type CtaOptions } from "./cta";
export { contact, type ContactOptions } from "./contact";
export { headline, type HeadlineOptions } from "./headline";
export { tagline, type TaglineOptions } from "./tagline";
export { servicesList, servicesListHeight, type ServicesListOptions, type ServiceItem } from "./services";
export { promoBadge, promoLabel, type PromoBadgeOptions } from "./promo";
export { validUntil, type ValidUntilOptions } from "./validUntil";
export { qr, qrMatrix, type QrOptions } from "./qr";
export { wrapElement, isHidden, type DesignCtx, type DesignColors, type Align } from "./shared";
export type { IconName } from "./icons";
