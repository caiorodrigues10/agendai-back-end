/**
 * Leitor mínimo de metadados TrueType/OpenType.
 *
 * O motor do Satori recebe os TTF já validados, mas o catálogo de estilo
 * precisa de duas garantias que não podem depender de `fc-query`: cobertura
 * real do cmap pt-BR e métricas conservadoras por família. Este leitor extrai
 * somente tabelas de metadados (`head`, `hhea`, `OS/2`, `cmap` e `name`),
 * sem(fontes externas, rasterização ou execução de código do arquivo).
 */

export type FontNameMetadata = {
  family: string;
  subfamily: string;
  fullName: string;
  version: string;
  postscriptName: string;
  license: string;
};

export type FontMetrics = {
  unitsPerEm: number;
  ascender: number;
  descender: number;
  lineGap: number;
  capHeight: number | null;
  xHeight: number | null;
  averageCharWidth: number;
  weightClass: number;
};

export type TrueTypeFontMetadata = {
  metrics: FontMetrics;
  names: FontNameMetadata;
  /** Pontos de código presentes no cmap Unicode. */
  codepoints: Set<number>;
};

type TableRecord = {
  tag: string;
  offset: number;
  length: number;
};

function readTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

function readTableRecords(view: DataView): Map<string, TableRecord> {
  const tables = new Map<string, TableRecord>();
  const numTables = view.getUint16(4);
  for (let index = 0; index < numTables; index += 1) {
    const recordOffset = 12 + index * 16;
    if (recordOffset + 16 > view.byteLength) break;
    const tag = readTag(view, recordOffset);
    tables.set(tag, {
      tag,
      offset: view.getUint32(recordOffset + 8),
      length: view.getUint32(recordOffset + 12),
    });
  }
  return tables;
}

function decodeUtf16Be(bytes: Uint8Array): string {
  if (bytes.length % 2 !== 0) return "";
  const units: number[] = [];
  for (let index = 0; index < bytes.length; index += 2) {
    units.push((bytes[index]! << 8) | bytes[index + 1]!);
  }
  return String.fromCharCode(...units);
}

function decodeMacRoman(bytes: Uint8Array): string {
  // Os campos Mac usados no catálogo são ASCII. Bytes altos viram U+FFFD em
  // vez de serem interpretados com o encoding local da máquina.
  return Array.from(bytes, (byte) => (byte < 0x80 ? String.fromCharCode(byte) : "�")).join("");
}

function parseNames(view: DataView, table: TableRecord): FontNameMetadata {
  const names = new Map<number, string>();
  const count = view.getUint16(table.offset + 2);
  const storageOffset = table.offset + view.getUint16(table.offset + 4);

  for (let index = 0; index < count; index += 1) {
    const recordOffset = table.offset + 6 + index * 12;
    if (recordOffset + 12 > view.byteLength) break;
    const platformId = view.getUint16(recordOffset);
    const nameId = view.getUint16(recordOffset + 6);
    const length = view.getUint16(recordOffset + 8);
    const offset = view.getUint16(recordOffset + 10);
    const start = storageOffset + offset;
    const end = start + length;
    if (start < 0 || end > view.byteLength) continue;

    const bytes = new Uint8Array(view.buffer, view.byteOffset + start, length);
    const value = platformId === 1 ? decodeMacRoman(bytes) : decodeUtf16Be(bytes);
    if (!names.has(nameId)) names.set(nameId, value.trim());
  }

  const family = names.get(16) ?? names.get(1) ?? "";
  const subfamily = names.get(17) ?? names.get(2) ?? "";
  return {
    family,
    subfamily,
    fullName: names.get(4) ?? "",
    version: names.get(5) ?? "",
    postscriptName: names.get(6) ?? "",
    license: names.get(13) ?? names.get(14) ?? "",
  };
}

function parseCmapFormat4(view: DataView, offset: number, codepoints: Set<number>): void {
  const segmentCount = view.getUint16(offset + 6) / 2;
  const endCodesOffset = offset + 14;
  const startCodesOffset = endCodesOffset + segmentCount * 2 + 2;
  const deltasOffset = startCodesOffset + segmentCount * 2;
  const rangeOffsetsOffset = deltasOffset + segmentCount * 2;

  for (let segment = 0; segment < segmentCount; segment += 1) {
    const endCode = view.getUint16(endCodesOffset + segment * 2);
    const startCode = view.getUint16(startCodesOffset + segment * 2);
    if (startCode === 0xffff) continue;
    const delta = view.getUint16(deltasOffset + segment * 2);
    const rangeOffset = view.getUint16(rangeOffsetsOffset + segment * 2);

    for (let code = startCode; code <= endCode; code += 1) {
      let glyphId: number;
      if (rangeOffset === 0) {
        glyphId = (code + delta) & 0xffff;
      } else {
        const glyphOffset =
          rangeOffsetsOffset +
          segment * 2 +
          rangeOffset +
          (code - startCode) * 2;
        if (glyphOffset + 2 > view.byteLength) continue;
        glyphId = view.getUint16(glyphOffset);
        if (glyphId !== 0) glyphId = (glyphId + delta) & 0xffff;
      }
      if (glyphId !== 0) codepoints.add(code);
    }
  }
}

function parseCmapFormat12(view: DataView, offset: number, codepoints: Set<number>): void {
  const groupCount = view.getUint32(offset + 12);
  for (let group = 0; group < groupCount; group += 1) {
    const groupOffset = offset + 16 + group * 12;
    if (groupOffset + 12 > view.byteLength) break;
    const startCode = view.getUint32(groupOffset);
    const endCode = view.getUint32(groupOffset + 4);
    // Limite defensivo: fontes legítimas não têm grupos de uma linha gigantes.
    if (endCode - startCode > 0x10_000) continue;
    for (let code = startCode; code <= endCode; code += 1) codepoints.add(code);
  }
}

function parseCmap(view: DataView, table: TableRecord): Set<number> {
  const codepoints = new Set<number>();
  const count = view.getUint16(table.offset + 2);
  const candidates: Array<{ platformId: number; encodingId: number; offset: number }> = [];

  for (let index = 0; index < count; index += 1) {
    const recordOffset = table.offset + 4 + index * 8;
    if (recordOffset + 8 > view.byteLength) break;
    candidates.push({
      platformId: view.getUint16(recordOffset),
      encodingId: view.getUint16(recordOffset + 2),
      offset: table.offset + view.getUint32(recordOffset + 4),
    });
  }

  candidates.sort((left, right) => {
    const score = (candidate: { platformId: number; encodingId: number }): number => {
      if (candidate.platformId === 3 && candidate.encodingId === 10) return 4;
      if (candidate.platformId === 0 && candidate.encodingId === 4) return 3;
      if (candidate.platformId === 3 && candidate.encodingId === 1) return 2;
      if (candidate.platformId === 0) return 1;
      return 0;
    };
    return score(right) - score(left);
  });

  for (const candidate of candidates) {
    if (candidate.offset + 4 > view.byteLength) continue;
    const format = view.getUint16(candidate.offset);
    if (format === 4) parseCmapFormat4(view, candidate.offset, codepoints);
    if (format === 12) parseCmapFormat12(view, candidate.offset, codepoints);
  }
  return codepoints;
}

export function parseTrueTypeFont(buffer: Uint8Array): TrueTypeFontMetadata {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (view.byteLength < 12) throw new Error("Arquivo de fonte inválido: cabeçalho curto");

  const tables = readTableRecords(view);
  const head = tables.get("head");
  const hhea = tables.get("hhea");
  const os2 = tables.get("OS/2");
  const cmap = tables.get("cmap");
  const name = tables.get("name");
  if (!head || !hhea || !os2 || !cmap || !name) {
    throw new Error("Arquivo de fonte inválido: tabela de metadados ausente");
  }

  const unitsPerEm = view.getUint16(head.offset + 18);
  const ascender = view.getInt16(hhea.offset + 4);
  const descender = view.getInt16(hhea.offset + 6);
  const lineGap = view.getInt16(hhea.offset + 8);
  const os2Version = view.getUint16(os2.offset);
  const averageCharWidth = view.getInt16(os2.offset + 2);
  const weightClass = view.getUint16(os2.offset + 4);
  const xHeight = os2Version >= 2 && os2.length >= 88 ? view.getInt16(os2.offset + 86) : null;
  const capHeight = os2Version >= 2 && os2.length >= 90 ? view.getInt16(os2.offset + 88) : null;

  return {
    metrics: {
      unitsPerEm,
      ascender,
      descender,
      lineGap,
      capHeight,
      xHeight,
      averageCharWidth,
      weightClass,
    },
    names: parseNames(view, name),
    codepoints: parseCmap(view, cmap),
  };
}
