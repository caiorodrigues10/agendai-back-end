/**
 * Contexto compartilhado das primitivas do gerador de designs.
 *
 * Todo elemento tem **id estável** (contrato do `DesignSpec.editable` e da
 * tabela de `nudge` do `DesignOverrides`) e passa por `wrapElement()`, que
 * aplica posição/escala extras do dono. Elemento oculto (`visible[id] =
 * false`) ou sem conteúdo não renderiza e **não reserva espaço** (regra de
 * ouro §1.3: o flyer só tem o que o dono preencheu).
 */
import { h, type VNode } from "../../_shared/h";
import type { DesignEditable, DesignFormat } from "../spec";
import type { StylePaletteMode } from "../style";
import type { DesignWarning } from "../types";

export type DesignColors = {
  bg: string;
  panel: string;
  accent: string;
  /** Tinta sobre accent (preto/branco por contraste). */
  accentInk: string;
  text: string;
  muted: string;
};

export type Align = "left" | "center" | "right";

export type DesignStyleTokens = {
  /** Perfil cromático selecionado (ausente = paleta legada da pele). */
  palette?: StylePaletteMode;
  background: {
    pattern?: "none" | "dots" | "lines" | "grid" | "waves";
    texture?: "none" | "grain" | "paper" | "halftone";
    intensity: number;
  };
  frame?: "none" | "line" | "double" | "corners";
  badge?: "pill" | "rect" | "circle" | "ribbon";
  textEffect?: "none" | "shadow" | "soft-shadow" | "outline";
  radius: number;
  spacing: number;
};

export type DesignCtx = {
  canvas: { w: number; h: number };
  format: DesignFormat;
  colors: DesignColors;
  fonts: { heading: string; body: string; script: string };
  align: Align;
  /** Escala global de texto (override `textScale`). */
  textScale: number;
  /** Tokens de estilo rico já resolvidos; defaults não alteram o legado. */
  style: DesignStyleTokens;
  density: "airy" | "full";
  warnings: DesignWarning[];
  /** Famílias realmente usadas (o motor carrega só estas no satori). */
  usedFonts: Set<string>;
  visible: (id: string) => boolean;
  nudge: (id: string) => { dx: number; dy: number; scale: number } | undefined;
  editable: (id: string) => DesignEditable | undefined;
  warn: (code: string, message: string, element?: string) => void;
  /** Registra uso de família (chamado pelas primitivas de texto). */
  useFont: (family: string) => void;
};

/** Limites globais do contrato de nudge, aplicados quando o design não declara outros. */
const DEFAULT_MIN_SCALE = 0.5;
const DEFAULT_MAX_SCALE = 2;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Efeito de texto limitado ao token do contrato. A lista é fechada e não
 * aceita CSS arbitrário; `none` devolve um objeto vazio para preservar os
 * bytes das famílias legadas.
 */
export function textEffectStyle(ctx: DesignCtx): Record<string, unknown> {
  switch (ctx.style.textEffect) {
    case "shadow":
      return { textShadow: "3px 4px 0 rgba(0,0,0,0.35)" };
    case "soft-shadow":
      return { textShadow: "0 5px 16px rgba(0,0,0,0.28)" };
    case "outline":
      return {
        textShadow:
          "-2px 0 0 currentColor, 2px 0 0 currentColor, 0 -2px 0 currentColor, " +
          "0 2px 0 currentColor, -2px -2px 0 currentColor, 2px -2px 0 currentColor, " +
          "-2px 2px 0 currentColor, 2px 2px 0 currentColor",
      };
    case "none":
    default:
      return {};
  }
}

/**
 * Resolve o nudge respeitando as capacidades do elemento.
 *
 * - somente ids declarados em `editable` podem ser transformados;
 * - `canMove: false` impede translate (a escala continua limitada);
 * - `minScale`/`maxScale` limitam a escala;
 * - o translate é limitado pela caixa já escalada, para o elemento não sair
 *   do canvas por causa da combinação scale + translate.
 */
export function resolveElementNudge(
  ctx: DesignCtx,
  id: string,
  box: { x: number; y: number; w: number; h?: number },
): { dx: number; dy: number; scale: number } | undefined {
  const requested = ctx.nudge(id);
  const editable = ctx.editable(id);
  if (!requested || !editable) return undefined;

  const minScale = editable.minScale ?? DEFAULT_MIN_SCALE;
  const maxScale = editable.maxScale ?? DEFAULT_MAX_SCALE;
  const scale = clamp(requested.scale, minScale, maxScale);
  if (scale !== requested.scale) {
    ctx.warn(
      "nudge-scale-clamped",
      `Escala de "${id}" limitada a ${scale} (permitido: ${minScale}–${maxScale}).`,
      id
    );
  }

  const canMove = editable.canMove !== false;
  if (!canMove && (requested.dx !== 0 || requested.dy !== 0)) {
    ctx.warn("nudge-move-denied", `O elemento "${id}" não pode ser movido.`, id);
  }

  const centerX = box.x + box.w / 2;
  const centerY = box.y + (box.h ?? 0) / 2;
  const halfW = (box.w * scale) / 2;
  const halfH = ((box.h ?? 0) * scale) / 2;
  const minDx = -centerX - halfW;
  const maxDx = ctx.canvas.w - centerX - halfW;
  const minDy = -centerY - halfH;
  const maxDy = ctx.canvas.h - centerY - halfH;

  // Se a caixa escalada é maior que o canvas, o centro é a única posição
  // estável; ainda assim a escala e o translate ficam dentro dos limites.
  const dx = canMove
    ? minDx > maxDx
      ? (minDx + maxDx) / 2
      : clamp(requested.dx, minDx, maxDx)
    : 0;
  const dy = canMove
    ? minDy > maxDy
      ? (minDy + maxDy) / 2
      : clamp(requested.dy, minDy, maxDy)
    : 0;

  return { dx, dy, scale };
}

/** Wrapper absoluto com nudge (translate + scale) do elemento. */
export function wrapElement(
  ctx: DesignCtx,
  id: string,
  box: { x: number; y: number; w: number; h?: number },
  child: unknown,
  style: Record<string, unknown> = {}
): VNode {
  const nudge = resolveElementNudge(ctx, id, box);
  return h(
    "div",
    {
      // Identificador estável para auditoria geométrica/QA (não altera pixels).
      "data-design-id": id,
      style: {
        position: "absolute",
        left: box.x,
        top: box.y,
        width: box.w,
        ...(box.h !== undefined ? { height: box.h } : {}),
        ...(nudge
          ? { transform: `translate(${nudge.dx}px, ${nudge.dy}px) scale(${nudge.scale})`, transformOrigin: "center center" }
          : {}),
        ...style,
      },
    },
    child
  );
}

/** Elemento oculto pelo dono? (bloco sem dado já sai antes disso). */
export function isHidden(ctx: DesignCtx, id: string): boolean {
  return ctx.visible(id) === false;
}
