/** Geometria de recorte cover compartilhada entre render e medição de scrim. */
export type PhotoFocal = { x: number; y: number };

export type CoverCrop = {
  scaledWidth: number;
  scaledHeight: number;
  left: number;
  top: number;
  width: number;
  height: number;
};

/**
 * Calcula o mesmo recorte cover para a medição de contraste e para a arte
 * final. O focal (0..1) escolhe a origem do recorte; o centro é o default.
 */
export function coverCropGeometry(
  imageWidth: number,
  imageHeight: number,
  targetWidth: number,
  targetHeight: number,
  focal: PhotoFocal = { x: 0.5, y: 0.5 },
): CoverCrop {
  const scale = Math.max(targetWidth / imageWidth, targetHeight / imageHeight);
  const scaledWidth = Math.ceil(imageWidth * scale);
  const scaledHeight = Math.ceil(imageHeight * scale);
  const maxLeft = Math.max(0, scaledWidth - targetWidth);
  const maxTop = Math.max(0, scaledHeight - targetHeight);
  const left = Math.max(0, Math.min(maxLeft, Math.round(maxLeft * focal.x)));
  const top = Math.max(0, Math.min(maxTop, Math.round(maxTop * focal.y)));
  return {
    scaledWidth,
    scaledHeight,
    left,
    top,
    width: Math.min(targetWidth, scaledWidth - left),
    height: Math.min(targetHeight, scaledHeight - top),
  };
}
