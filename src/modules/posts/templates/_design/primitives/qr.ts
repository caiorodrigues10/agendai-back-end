/**
 * Primitiva QR — QR Code real do destino escolhido pelo dono (Fase 2).
 *
 * Matriz gerada pela lib `qrcode` (MIT) e desenhada como módulos escuros
 * posicionados — sem canvas no worker. O bloco tem placa de contraste
 * (fundo claro sempre que o módulo for escuro): QR claro sobre arte escura
 * não lê.
 *
 * Dado ausente/inválido → `null` + warning (nunca quebra o render).
 */
import QRCode from "qrcode";
import { h, type VNode } from "../../_shared/h";
import { isHidden, wrapElement, type DesignCtx } from "./shared";

export type QrOptions = {
  id: string;
  /** URL/texto do QR (do dono). */
  value: string | null | undefined;
  x: number;
  y: number;
  /** Largura/altura do bloco (placa incluída). */
  size: number;
  /** Cor dos módulos (default preto — contraste garantido). */
  color?: string;
  /** Cor da placa (default branco). */
  background?: string;
  radius?: number;
};

/** Matriz do QR (true = módulo escuro). Exportado p/ testes sem render. */
export function qrMatrix(value: string): boolean[][] | null {
  try {
    const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
    const { size, data } = qr.modules;
    const rows: boolean[][] = [];
    for (let r = 0; r < size; r++) {
      const row: boolean[] = [];
      for (let c = 0; c < size; c++) row.push(Boolean(data[r * size + c]));
      rows.push(row);
    }
    return rows;
  } catch {
    return null;
  }
}

export function qr(ctx: DesignCtx, opts: QrOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  const value = opts.value?.trim();
  if (!value) return null; // sem dado → sem bloco (regra de ouro)

  const matrix = qrMatrix(value);
  if (!matrix) {
    ctx.warn("qr-invalid", `Conteúdo de QR inválido em "${opts.id}" (o bloco não foi desenhado).`, opts.id);
    return null;
  }

  const n = matrix.length;
  const quiet = 2; // margem de silêncio (módulos)
  const module = Math.max(2, Math.floor(opts.size / (n + quiet * 2)));
  const grid = module * n;
  const plate = grid + module * quiet * 2;
  const dark = opts.color ?? "#000000";
  const light = opts.background ?? "#FFFFFF";

  const cells: unknown[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!matrix[r][c]) continue;
      cells.push(
        h("div", {
          style: {
            position: "absolute" as const,
            left: module * quiet + c * module,
            top: module * quiet + r * module,
            width: module,
            height: module,
            background: dark,
          },
        })
      );
    }
  }

  // Caixa externa de tamanho EXATO (`size`) com a placa centralizada — o
  // layout posiciona sem precisar repassar a matriz.
  const node = h(
    "div",
    {
      style: {
        width: opts.size,
        height: opts.size,
        display: "flex" as const,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
    },
    h(
      "div",
      {
        style: {
          position: "relative" as const,
          width: plate,
          height: plate,
          background: light,
          borderRadius: opts.radius ?? 12,
        },
      },
      cells
    )
  );

  return wrapElement(ctx, opts.id, { x: opts.x, y: opts.y, w: opts.size, h: opts.size }, node);
}
