/**
 * Registro das famílias de layout (10 legadas + 4 do lote A + Capa da Fase 1).
 *
 * Cada família declara:
 *  - `promotional`: desenho comercial por natureza; não é oferecido a
 *    segmentos com `advertisingRestricted` (R1);
 *  - `commercialBlocks`: blocos que a família sabe renderizar quando o dono
 *    preencheu o dado; o resolve remove todos eles no gate restrito;
 *  - `qr`: a família desenha o QR do dono quando ele informa o destino.
 *
 * `getLayout()` cai na Capa para `layoutId` desconhecido (compatibilidade:
 * designs v1 continuam idênticos).
 */
import { buildCover } from "./cover";
import { buildOuroEscuro } from "./ouro-escuro";
import { buildSplitClaro } from "./phase2/split-claro";
import { buildPosterPromo } from "./phase2/poster-promo";
import { buildEditorial } from "./phase2/editorial";
import { buildNeonVidro } from "./phase2/neon-vidro";
import { buildValePresente } from "./phase2/vale-presente";
import { buildRetroVintage } from "./phase2/retro-vintage";
import { buildFotoCheiaCartao } from "./phase2/foto-cheia-cartao";
import { buildGeometricoColorido } from "./phase2/geometrico-colorido";
import { buildTipograficoMinimo } from "./phase2/tipografico-minimo";
import { buildGradeModular } from "./phase3/grade-modular";
import { buildTicketServicos } from "./phase3/ticket-servicos";
import { buildSpotlightCirculo } from "./phase3/spotlight-circulo";
import { buildRibbonEditorial } from "./phase3/ribbon-editorial";
import { promoLabel } from "../primitives/promo";
import type { LayoutFamily } from "./types";

const ALL_COMMERCIAL_BLOCKS = ["promo", "price", "services", "validity"] as const;

/** Capa (Fase 1) adaptada ao contrato das famílias. */
const capa: LayoutFamily = {
  id: "capa",
  promotional: false,
  commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
  qr: false,
  build: (args) =>
    buildCover({
      ctx: args.ctx,
      data: args.data,
      photo: args.photo,
      treatment: args.treatment,
      scrim: args.scrim,
      motif: args.motif,
      promo: args.data.promo ? { label: promoLabel(args.data.promo) } : null,
    }),
};

export const LAYOUTS: Record<string, LayoutFamily> = {
  capa,
  "ouro-escuro": {
    id: "ouro-escuro",
    promotional: false,
    commercialBlocks: ["promo", "validity"],
    qr: true,
    build: buildOuroEscuro,
  },
  "split-claro": {
    id: "split-claro",
    promotional: false,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    build: buildSplitClaro,
  },
  "poster-promo": {
    id: "poster-promo",
    promotional: true,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    build: buildPosterPromo,
  },
  editorial: {
    id: "editorial",
    promotional: false,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    build: buildEditorial,
  },
  "neon-vidro": {
    id: "neon-vidro",
    promotional: false,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    build: buildNeonVidro,
  },
  "vale-presente": {
    id: "vale-presente",
    promotional: true,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    build: buildValePresente,
  },
  "retro-vintage": {
    id: "retro-vintage",
    promotional: false,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    build: buildRetroVintage,
  },
  "foto-cheia-cartao": {
    id: "foto-cheia-cartao",
    promotional: false,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    build: buildFotoCheiaCartao,
  },
  "geometrico-colorido": {
    id: "geometrico-colorido",
    promotional: false,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    build: buildGeometricoColorido,
  },
  "tipografico-minimo": {
    id: "tipografico-minimo",
    promotional: false,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    build: buildTipograficoMinimo,
  },
  // ── Lote A da Fase A (Design v3) ─────────────────────────────────────────
  "grade-modular": {
    id: "grade-modular",
    promotional: false,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    optionalPhotoTreatment: "cutout",
    build: buildGradeModular,
  },
  "ticket-servicos": {
    id: "ticket-servicos",
    promotional: true,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    optionalPhotoTreatment: "cutout",
    build: buildTicketServicos,
  },
  "spotlight-circulo": {
    id: "spotlight-circulo",
    promotional: false,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    optionalPhotoTreatment: "circle",
    build: buildSpotlightCirculo,
  },
  "ribbon-editorial": {
    id: "ribbon-editorial",
    promotional: false,
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    qr: true,
    optionalPhotoTreatment: "cutout",
    build: buildRibbonEditorial,
  },
};

/** Família do layout (fallback = Capa, como no render de designs v1). */
export function getLayout(layoutId: string): LayoutFamily {
  return LAYOUTS[layoutId] ?? LAYOUTS.capa;
}

/** Ids conhecidos (catálogo/validação de build). */
export const LAYOUT_IDS = Object.keys(LAYOUTS);
