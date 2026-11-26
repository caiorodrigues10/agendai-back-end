/**
 * Utilitários privados das famílias da Fase 2.
 *
 * Este arquivo fica deliberadamente dentro de `layouts/phase2`: as famílias
 * podem partilhar a mesma política de presença, ajuste de texto e
 * geometria sem alterar o contrato público dos layouts da Fase 1.
 *
 * Regra central: um bloco só entra na pilha quando o dono forneceu o dado
 * correspondente. Não existe espaço reservado para headline, lista, CTA,
 * validade ou QR vazios.
 */
import { estimateWrappedLines } from "../../../_engine/fit";
import {
  headline,
  promoLabel,
  text,
  type HeadlineOptions,
} from "../../primitives";
import type { DesignCtx } from "../../primitives/shared";
import { anchorUp, present, type AnchorBlock } from "../kit";
import type { DesignPromo } from "../../spec";
import type { LayoutArgs, LayoutData } from "../types";

export type Phase2Presence = {
  logo: boolean;
  businessName: boolean;
  headline: boolean;
  highlight: boolean;
  tagline: boolean;
  cta: boolean;
  validUntil: boolean;
  qr: boolean;
  contacts: boolean;
  services: boolean;
  promo: boolean;
};

export type Phase2ServiceItem = NonNullable<LayoutData["services"]>[number];

/** Serviços válidos do dono (sem entradas vazias e no limite do contrato). */
export function phase2Services(data: LayoutData): Phase2ServiceItem[] {
  return (data.services ?? [])
    .filter((item) => Boolean(item?.name?.trim()))
    .slice(0, 8);
}

/**
 * Presença de todos os blocos editáveis. `visible` continua sendo respeitado:
 * o dado do dono pode existir e, ainda assim, o elemento estar oculto.
 */
export function phase2Presence(args: LayoutArgs): Phase2Presence {
  const { ctx, data } = args;
  const services = phase2Services(data);
  const promoText = data.promo ? promoLabel(data.promo) : "";
  return {
    // Uma imagem de logo também é dado do dono e pode existir sem nome. Quando
    // só existe monograma, ocultar `businessName` oculta as duas representações.
    logo:
      ctx.visible("logo") !== false &&
      (Boolean(data.logoUrl?.trim()) ||
        present(ctx, "businessName", data.businessName)),
    businessName: present(ctx, "businessName", data.businessName),
    headline: present(ctx, "headline", data.headline),
    highlight: present(ctx, "highlight", data.highlight),
    tagline: present(ctx, "tagline", data.tagline),
    cta: present(ctx, "cta", data.cta),
    validUntil: present(ctx, "validUntil", data.validUntil),
    qr: present(ctx, "qr", data.qr),
    contacts:
      present(ctx, "contacts", data.whatsapp) ||
      present(ctx, "contacts", data.instagram) ||
      present(ctx, "contacts", data.address),
    services: ctx.visible("services") !== false && services.length > 0,
    promo: ctx.visible("promo") !== false && Boolean(promoText.trim()),
  };
}

/** Métricas compactas para a lista opcional de serviços. */
export function phase2ServiceMetrics(
  ctx: DesignCtx,
  count: number,
  rowHeight?: number
): { rowHeight: number; fontSize: number; height: number } {
  const fallbackRow = ctx.format === "story" ? 52 : ctx.format === "portrait" ? 46 : 42;
  const row = rowHeight ?? fallbackRow;
  // `servicesList` multiplica a fonte pelo textScale. O tamanho base é
  // reduzido para que a fonte efetiva continue cabendo na linha.
  const scale = Math.max(1, ctx.textScale);
  const maxBase = Math.max(12, Math.floor((row * 0.52) / scale));
  const preferred = ctx.format === "story" ? 25 : 23;
  const fontSize = Math.max(12, Math.min(preferred, maxBase));
  return { rowHeight: row, fontSize, height: count * row };
}

/**
 * Métrica de uma lista com 1–8 serviços em qualquer formato.
 *
 * A lista usa a altura realmente disponível, respeitando um teto por linha.
 * A fonte e o ícone crescem junto com a linha; sem serviço, o chamador não
 * reserva nem cria o bloco.
 */
export function phase2SparseServiceMetrics(
  ctx: DesignCtx,
  count: number,
  availableHeight: number,
  opts: {
    minRowHeight?: number;
    maxRowHeight?: number;
    maxFontSize?: number;
  } = {},
): { rowHeight: number; fontSize: number; height: number; blockHeight: number } {
  const base = phase2ServiceMetrics(ctx, count);
  if (count < 1 || count > 8) {
    return {
      ...base,
      blockHeight: count * base.rowHeight + 56,
    };
  }

  const usableHeight = Math.max(0, availableHeight - 56);
  const minRowHeight = Math.max(30, opts.minRowHeight ?? 48);
  const maxRowHeight = Math.max(minRowHeight, opts.maxRowHeight ?? 120);
  const rowHeight = Math.round(
    Math.min(maxRowHeight, Math.max(minRowHeight, usableHeight / count)),
  );
  const scale = Math.max(1, ctx.textScale);
  const maxBase = Math.max(20, Math.floor((rowHeight * 0.42) / scale));
  const maxFontSize = Math.max(20, opts.maxFontSize ?? 34);
  const fontSize = Math.max(20, Math.min(maxFontSize, maxBase));

  return {
    rowHeight,
    fontSize,
    height: count * rowHeight,
    blockHeight: count * rowHeight + 56,
  };
}

/**
 * Métrica para listas que contêm apenas nomes de serviços/áreas de atuação.
 *
 * Em segmentos sem publicidade, preço e promoção são removidos pelo gate de
 * conteúdo. Nesse caso, aumentar a altura útil da lista não inventa dado:
 * distribui as linhas reais pela área disponível e melhora a leitura dos
 * nomes que o dono informou. Listas com preço, promoção ou validade
 * preservam a métrica comercial original.
 */
export function phase2NamedOnlyServiceMetrics(
  ctx: DesignCtx,
  services: Phase2ServiceItem[],
  availableHeight: number,
  opts: {
    minRowHeight?: number;
    maxRowHeight?: number;
    maxFontSize?: number;
    hasPromo: boolean;
    hasValidUntil: boolean;
  },
): { rowHeight: number; fontSize: number; height: number; blockHeight: number } | undefined {
  if (services.length === 0 || opts.hasPromo || opts.hasValidUntil) return undefined;
  const hasPrice = services.some(
    (item) => item.price !== null && item.price !== undefined,
  );
  if (hasPrice) return undefined;
  return phase2SparseServiceMetrics(ctx, services.length, availableHeight, opts);
}

/**
 * Métrica das listas esparsas em story.
 *
 * Com 1–4 serviços, a família precisa ocupar a altura útil disponível em vez
 * de deixar um bloco minúsculo no meio da arte. A linha cresce, a fonte e o
 * ícone Lucide acompanham esse crescimento e a lista permanece limitada pelo
 * espaço real disponibilizado pelo layout.
 */
export function phase2SparseStoryServiceMetrics(
  ctx: DesignCtx,
  count: number,
  availableHeight: number,
  opts: { reservedHeight?: number; minRowHeight?: number; maxRowHeight?: number } = {}
): { rowHeight: number; fontSize: number; height: number; blockHeight: number } {
  const base = phase2ServiceMetrics(ctx, count);
  if (ctx.format !== "story" || count < 1 || count > 4) {
    return {
      ...base,
      blockHeight: count * base.rowHeight + 56,
    };
  }

  const reservedHeight = Math.max(0, opts.reservedHeight ?? 0);
  const usableHeight = Math.max(220, availableHeight - reservedHeight);
  const minRowHeight = Math.max(64, opts.minRowHeight ?? 76);
  const maxRowHeight = Math.max(minRowHeight, opts.maxRowHeight ?? 144);
  const rowHeight = Math.round(
    Math.min(maxRowHeight, Math.max(minRowHeight, (usableHeight - 56) / count))
  );
  const scale = Math.max(1, ctx.textScale);
  const maxBase = Math.max(24, Math.floor((rowHeight * 0.42) / scale));
  const fontSize = Math.max(24, Math.min(34, maxBase));

  return {
    rowHeight,
    fontSize,
    height: count * rowHeight,
    blockHeight: count * rowHeight + 56,
  };
}

/** Altura real ocupada pela validade depois de aplicar `textScale`. */
export function phase2ValidityHeight(
  fontSize: number,
  textScale = 1,
  shape: "pill" | "text" = "pill"
): number {
  const scaled = Math.max(14, Math.round(fontSize * Math.max(0.6, textScale)));
  if (shape === "pill") {
    const padY = Math.round(scaled * 0.5);
    return Math.ceil(scaled * 1.2 + padY * 2);
  }
  return Math.ceil(scaled * 1.2);
}

export type Phase2StackSpec = {
  key: string;
  /** Altura desejada. */
  h: number;
  /** Altura mínima ainda legível. */
  minH: number;
  /** Espaço entre este bloco e o próximo acima. */
  gap: number;
  minGap: number;
  /** Lista opcional: a altura é `count × rowHeight` + folgas dos filetes. */
  service?: { count: number; desiredRow: number; minRow?: number; extraH?: number };
};

export type Phase2StackLayout = {
  blocks: AnchorBlock[];
  anchors: Record<string, number>;
  heights: Record<string, number>;
  stackH: number;
  stackTop: number;
  serviceRow?: number;
};

/**
 * Encolhe a pilha de baixo para cima até ela caber no espaço disponível.
 *
 * Primeiro são preservados todos os blocos. Se a soma desejada não cabe,
 * os blocos simples chegam aos seus mínimos e a lista de serviços recebe
 * a altura restante (nunca some). Isso mantém headline, serviços e rodapé
 * em faixas distintas, inclusive no pior caso de oito serviços + QR.
 */
export function phase2FitStack(
  bottom: number,
  availableH: number,
  specs: Phase2StackSpec[]
): Phase2StackLayout {
  const desiredH = specs.reduce((sum, spec) => sum + spec.h + spec.gap, 0);
  let blocks: AnchorBlock[];
  let serviceRow: number | undefined;

  if (desiredH <= availableH) {
    blocks = specs.map((spec) => ({
      key: spec.key,
      h: spec.service
        ? spec.service.count * spec.service.desiredRow + (spec.service.extraH ?? 0)
        : spec.h,
      gap: spec.gap,
    }));
  } else {
    const minGaps = specs.map((spec, index) => (index === specs.length - 1 ? 0 : spec.minGap));
    const serviceSpec = specs.find((spec) => spec.service);
    const serviceExtraH = serviceSpec?.service?.extraH ?? 0;
    const fixedMinH = specs.reduce(
      (sum, spec, index) =>
        sum + (spec.service ? 0 : spec.minH) + minGaps[index],
      0
    );
    const remainingForService = Math.max(0, availableH - fixedMinH - serviceExtraH);
    const count = serviceSpec?.service?.count ?? 0;
    const desiredRow = serviceSpec?.service?.desiredRow ?? 0;
    const minRow = serviceSpec?.service?.minRow ?? 28;
    serviceRow = count
      ? Math.max(
          16,
          Math.min(
            desiredRow,
            Math.max(minRow, Math.floor(remainingForService / count))
          )
        )
      : undefined;

    blocks = specs.map((spec, index) => ({
      key: spec.key,
      h: spec.service
        ? count * (serviceRow ?? minRow) + serviceExtraH
        : spec.minH,
      gap: minGaps[index],
    }));
  }

  const anchors = anchorUp(bottom, blocks);
  const heights: Record<string, number> = {};
  for (const block of blocks) heights[block.key] = block.h;
  const stackH = blocks.reduce((sum, block) => sum + block.h + (block.gap ?? 0), 0);
  return {
    blocks,
    anchors,
    heights,
    stackH,
    stackTop: blocks.length ? bottom - stackH : bottom,
    ...(serviceRow !== undefined ? { serviceRow } : {}),
  };
}

/** Limite conservador de caracteres para uma linha de largura `width`. */
export function phase2MaxChars(
  width: number,
  fontSize: number,
  textScale = 1,
  charFactor = 0.62,
  padding = 0
): number {
  const effectiveFont = Math.max(1, fontSize * Math.max(1, textScale));
  return Math.max(4, Math.floor(Math.max(0, width - padding) / (effectiveFont * charFactor)));
}

/** Texto de promoção do dono, limitado para não estourar o selo. */
export function phase2PromoText(
  promo: DesignPromo | null | undefined,
  width: number,
  fontSize: number,
  textScale = 1
): string {
  if (!promo) return "";
  const label = promoLabel(promo).trim();
  if (!label) return "";
  const effectiveFont = Math.max(1, fontSize * Math.max(1, textScale));
  return phase2OneLine(label, phase2MaxChars(width, fontSize, textScale, 0.62, effectiveFont * 1.4));
}

/**
 * Texto de uma linha com fallback de reticências. É usado apenas para
 * linhas cujo primitive não possui `fit` (CTA/contatos/validade); o valor
 * continua sendo exclusivamente do dono.
 */
export function phase2OneLine(value: string, maxChars: number): string {
  const clean = value.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/** Limita o conjunto de contatos para que a linha não ultrapasse a coluna. */
export function phase2ContactParts(
  parts: Array<string | null | undefined>,
  maxChars: number
): string[] {
  const out: string[] = [];
  let remaining = Math.max(12, maxChars);
  for (const raw of parts) {
    const part = raw?.trim();
    if (!part) continue;
    const separator = out.length ? 5 : 0;
    const available = remaining - separator;
    if (available <= 0) break;
    const clipped = phase2OneLine(part, available);
    out.push(clipped);
    remaining -= clipped.length + separator;
  }
  return out;
}

/** Limita a validade ao espaço disponível, mantendo o texto do dono. */
export function phase2Validity(
  value: string,
  width: number,
  fontSize: number,
  textScale = 1
): string {
  // A primitiva reserva ícone + padding; 0,56 é o fator conservador usado
  // pela própria primitiva para estimar a largura do texto.
  const effectiveFont = Math.max(1, fontSize * Math.max(1, textScale));
  const chars = Math.max(
    8,
    Math.floor((width - effectiveFont * 3.1) / Math.max(1, effectiveFont * 0.56))
  );
  return phase2OneLine(value, chars);
}

export type Phase2HeadlineOptions = {
  id: string;
  value: string;
  highlight?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
  color: string;
  highlightColor?: string;
  align?: HeadlineOptions["align"];
  minFontSize?: number;
  lineHeight?: number;
};

/**
 * Headline com fit e sem estouro mesmo no pior caso. A primitiva de headline
 * preserva a palavra em destaque; para textos excepcionalmente longos ela
 * cai para `text`, que reduz a fonte e acrescenta reticências dentro da
 * caixa. Nenhum texto de slot ou texto inventado é usado.
 */
export function phase2Headline(ctx: DesignCtx, opts: Phase2HeadlineOptions): unknown {
  const minFontSize = opts.minFontSize ?? 30;
  const lineHeight = opts.lineHeight ?? 1.05;
  const estimatedMinHeight =
    estimateWrappedLines(opts.value, minFontSize, opts.w, 0.74) * minFontSize * lineHeight;

  if (estimatedMinHeight > opts.h) {
    return text(ctx, {
      id: opts.id,
      value: opts.value,
      x: opts.x,
      y: opts.y,
      w: opts.w,
      h: opts.h,
      fontSize: opts.fontSize,
      role: "heading",
      fontWeight: 800,
      color: opts.color,
      align: opts.align,
      fit: true,
      minFontSize: Math.max(16, minFontSize - 10),
      lineHeight,
    });
  }

  return headline(ctx, {
    id: opts.id,
    value: opts.value,
    highlight: opts.highlight,
    x: opts.x,
    y: opts.y,
    w: opts.w,
    h: opts.h,
    fontSize: opts.fontSize,
    color: opts.color,
    highlightColor: opts.highlightColor,
    align: opts.align,
    fit: true,
    minFontSize,
    lineHeight,
  });
}
