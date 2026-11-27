/**
 * Contrato dos layouts do gerador (10 famílias legadas + 4 do lote A).
 *
 * Um layout é função pura: (ctx, dados, foto, tratamento, scrim, motivo)
 * ⇒ camadas + zona de texto. Posições em **frações do canvas** por formato,
 * blocos ancorados (top-down ou bottom-up) e present() por bloco: nada é
 * reservado sem dado do dono (regra de ouro §1.3).
 *
 * O registro (`layouts/index.ts`) declara ainda se a família é
 * **promocional** (tem selo/preço/vale — gate R1) e se ela tem **slot de QR**.
 */
import type { Layer, Rect } from "../../_engine/types";
import type { DesignCtx } from "../primitives/shared";
import type { ServiceItem } from "../primitives/services";
import type { DesignCommercialBlock, DesignFormat, DesignPromo, DesignVariant } from "../spec";

export type LayoutTexts = {
  /** Textos já sanitizados ("" = ausente → bloco não renderiza). */
  businessName: string;
  headline: string;
  highlight: string;
  tagline: string;
  cta: string;
  whatsapp: string;
  instagram: string;
  address: string;
  logoUrl: string | null;
  /** Forma da logo fornecida pelo dono (round, square ou none). */
  logoShape: "round" | "square" | "none";
};

export type LayoutData = LayoutTexts & {
  /** Serviços do dono (≤8, já sanitizados; preço pode ser null). */
  services: ServiceItem[];
  /** Promoção do dono (null = sem selo). */
  promo: DesignPromo | null;
  /** Validade escrita pelo dono ("" = sem bloco). */
  validUntil: string;
  /** Destino do QR (overrides.qr; "" = sem QR). */
  qr: string;
};

export type LayoutPhoto = {
  src: string;
  fallback?: string;
  focal?: { x: number; y: number };
};

export type LayoutTreatment = "full" | "cutout" | "circle" | "duotone" | "none";

export type LayoutArgs = {
  ctx: DesignCtx;
  data: LayoutData;
  photo: LayoutPhoto | null;
  treatment: LayoutTreatment;
  /** Opacidade do scrim calibrada pela luminância da zona do texto. */
  scrim: number;
  motif: DesignVariant["motif"];
};

export type LayoutResult = {
  layers: Layer[];
  /** Zona do texto principal (medição de luminância → scrim). */
  textZone: Rect;
  /** Onde a foto ocupa o canvas (default = cobertura total). */
  photoRect?: Rect;
};

export type LayoutFamily = {
  id: string;
  /** Família com bloco promocional/preço → não serve segmento R1. */
  promotional: boolean;
  /** Blocos comerciais possíveis nesta família (gate por segmento). */
  commercialBlocks: DesignCommercialBlock[];
  /** Este layout desenha QR quando o dono informa o destino. */
  qr: boolean;
  /** Tratamento aplicado quando a foto é opcional e o dono a enviou. */
  optionalPhotoTreatment?: Exclude<LayoutTreatment, "none">;
  build: (args: LayoutArgs) => LayoutResult;
};

export type { DesignFormat };
