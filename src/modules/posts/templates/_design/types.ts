/**
 * Tipos do pipeline de resolve (design + pele + overrides + dados → camadas).
 */
import type { Layer } from "../_engine/types";
import type { DesignData, DesignFormat, DesignOverrides, DesignSpec } from "./spec";
import type { DesignSegment } from "./spec";

export type DesignWarning = {
  /** Código estável para o editor traduzir/exibir. */
  code: string;
  message: string;
  /** Id do elemento (quando o aviso é localizado). */
  element?: string;
};

export type ResolvedPhoto = {
  src: string;
  rect: { x: number; y: number; w: number; h: number };
  /** Enquadramento usado no recorte final; a medição deve usar o mesmo valor. */
  focal?: { x: number; y: number };
  /** Zona onde o texto principal cai (para medir luminância da foto). */
  textZone: { x: number; y: number; w: number; h: number };
};

export type ResolveResult = {
  layers: Layer[];
  warnings: DesignWarning[];
  meta: {
    format: DesignFormat;
    segment: DesignSegment;
    bg: string;
    /** Cores finais depois das guardas de contraste (auditoria/QA). */
    colors: {
      bg: string;
      panel: string;
      accent: string;
      accentInk: string;
      text: string;
      muted: string;
    };
    hasPhoto: boolean;
    /** Famílias usadas → `RenderSpec.fontFamilies`. */
    fontFamilies: string[];
    /** Sugestões do design não aceitas pelo dono (placeholder, nunca no render). */
    suggestions: Record<string, string>;
    /** Foto detectada para o chamador medir luminância (scrim). */
    photo?: ResolvedPhoto;
    /** Zona de texto sobre a foto (scrim é aplicado no 2º passo). */
    textZone?: { x: number; y: number; w: number; h: number };
  };
};

export type { DesignData, DesignFormat, DesignOverrides, DesignSpec, DesignSegment };
