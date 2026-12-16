/**
 * `unpdf` é ESM-only e publica os tipos pelo mapa `exports` — o
 * `moduleResolution: node` (node10) deste projeto não resolve esse mapa.
 *
 * A declaração local cobre só a parte usada pelo leitor de PDF da importação
 * (`getDocumentProxy`).
 */
declare module "unpdf" {
  export interface UnpdfTextItem {
    str: string;
    transform: [number, number, number, number, number, number];
    height: number;
  }

  export interface UnpdfDocumentProxy {
    numPages: number;
    getPage(pageNumber: number): Promise<{
      getTextContent(): Promise<{ items: (UnpdfTextItem | { type: string })[] }>;
    }>;
    destroy(): Promise<void>;
  }

  export function getDocumentProxy(
    data: Uint8Array | ArrayBuffer,
    options?: Record<string, unknown>,
  ): Promise<UnpdfDocumentProxy>;

}
