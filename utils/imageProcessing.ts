import JSZip from 'jszip';
import FileSaver from 'file-saver';
import {
  SlicedImage,
  OutputFormat,
  CellOffset,
  CellOffsets,
  EraserStroke,
  CellMasks,
} from '../types';

/**
 * Cell geometry for a grid. Kept in one place so the preview overlay and the
 * canvas export agree on the same integer pixel values — computing them
 * separately used to drift by a pixel on sheets that do not divide evenly.
 */
export interface SliceGeometry {
  cellWidth: number;
  cellHeight: number;
  outputWidth: number;
  outputHeight: number;
}

export const getSliceGeometry = (
  imageWidth: number,
  imageHeight: number,
  rows: number,
  cols: number,
  trimX: number,
  trimY: number,
): SliceGeometry => {
  const cellWidth = Math.floor(imageWidth / Math.max(1, cols));
  const cellHeight = Math.floor(imageHeight / Math.max(1, rows));
  return {
    cellWidth,
    cellHeight,
    outputWidth: Math.max(0, cellWidth - trimX * 2),
    outputHeight: Math.max(0, cellHeight - trimY * 2),
  };
};

/**
 * Paints eraser strokes onto a cell canvas. Uses `destination-out` to clear
 * alpha for PNG/GIF, or paints `fillColor` (white) for opaque JPG output.
 */
export const applyEraserStrokes = (
  ctx: CanvasRenderingContext2D,
  strokes: EraserStroke[] | undefined,
  fillColor?: string,
): void => {
  if (!strokes || strokes.length === 0) return;

  ctx.save();
  if (fillColor) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = fillColor;
    ctx.fillStyle = fillColor;
  } else {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = '#000000';
    ctx.fillStyle = '#000000';
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    const radius = Math.max(0.5, stroke.size / 2);
    if (stroke.points.length === 1) {
      const [p] = stroke.points;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.lineWidth = stroke.size;
    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (let i = 1; i < stroke.points.length; i++) {
      ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
    }
    ctx.stroke();
  }
  ctx.restore();
};

/**
 * Finds the offset (in source pixels) that places the visible sprite content
 * of a cell right at the center of its output frame, used for magnetic
 * snapping to the center guidelines while dragging.
 *
 * Samples the cell at its current offset so sprites whose cut-off edges were
 * pulled into view snap using their full visible bounds.
 */
export const computeCellSnapOffset = (
  img: HTMLImageElement,
  row: number,
  col: number,
  cellWidth: number,
  cellHeight: number,
  trimX: number,
  trimY: number,
  currentOffset: CellOffset = { x: 0, y: 0 },
  strokes?: EraserStroke[],
): CellOffset | null => {
  const outputWidth = Math.max(0, cellWidth - trimX * 2);
  const outputHeight = Math.max(0, cellHeight - trimY * 2);
  if (outputWidth <= 0 || outputHeight <= 0) return null;

  const canvas = document.createElement('canvas');
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.clearRect(0, 0, outputWidth, outputHeight);
  ctx.drawImage(
    img,
    -(col * cellWidth + trimX) + Math.round(currentOffset.x),
    -(row * cellHeight + trimY) + Math.round(currentOffset.y),
  );
  applyEraserStrokes(ctx, strokes);

  const { data } = ctx.getImageData(0, 0, outputWidth, outputHeight);

  // Detect whether the frame uses transparency; otherwise fall back to a
  // uniform corner background color (e.g. opaque JPG sprite sheets).
  let hasAlpha = false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 250) {
      hasAlpha = true;
      break;
    }
  }

  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let hasUniformBg = false;

  if (!hasAlpha) {
    const corners = [
      0,
      (outputWidth - 1) * 4,
      (outputHeight - 1) * outputWidth * 4,
      ((outputHeight - 1) * outputWidth + (outputWidth - 1)) * 4,
    ];
    for (let i = 0; i < corners.length; i++) {
      const ci = corners[i];
      let matches = 0;
      for (let j = 0; j < corners.length; j++) {
        const cj = corners[j];
        const dist =
          Math.abs(data[ci] - data[cj]) +
          Math.abs(data[ci + 1] - data[cj + 1]) +
          Math.abs(data[ci + 2] - data[cj + 2]);
        if (dist <= 30) matches++;
      }
      if (matches >= 3) {
        bgR = data[ci];
        bgG = data[ci + 1];
        bgB = data[ci + 2];
        hasUniformBg = true;
        break;
      }
    }
    if (!hasUniformBg) return null;
  }

  let minX = outputWidth;
  let minY = outputHeight;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < outputHeight; y++) {
    const rowOffset = y * outputWidth * 4;
    for (let x = 0; x < outputWidth; x++) {
      const idx = rowOffset + x * 4;
      const isContent = hasAlpha
        ? data[idx + 3] > 16
        : Math.abs(data[idx] - bgR) +
            Math.abs(data[idx + 1] - bgG) +
            Math.abs(data[idx + 2] - bgB) >
          36;
      if (isContent) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const contentCenterX = (minX + maxX + 1) / 2;
  const contentCenterY = (minY + maxY + 1) / 2;

  return {
    x: Math.round(currentOffset.x + (outputWidth / 2 - contentCenterX)),
    y: Math.round(currentOffset.y + (outputHeight / 2 - contentCenterY)),
  };
};

/** Releases the blob URLs held by a batch of slices. */
export const releaseSlices = (images: SlicedImage[]): void => {
  images.forEach((img) => URL.revokeObjectURL(img.url));
};

export const sliceImage = async (
  imageSrc: string,
  rows: number,
  cols: number,
  format: OutputFormat,
  trimX: number = 0,
  trimY: number = 0,
  signal?: AbortSignal,
  offsets?: CellOffsets,
  masks?: CellMasks,
  frameOrder?: number[],
): Promise<SlicedImage[]> => {
  const img = await loadImage(imageSrc);

  if (!rows || rows < 1 || !cols || cols < 1) return [];

  const { cellWidth, cellHeight, outputWidth, outputHeight } = getSliceGeometry(
    img.width,
    img.height,
    rows,
    cols,
    trimX,
    trimY,
  );

  if (outputWidth <= 0 || outputHeight <= 0) return [];

  const mimeType = format === 'png' ? 'image/png' : 'image/jpeg';
  const ext = format === 'png' ? '.png' : '.jpg';

  // One reusable canvas: allocating 64 of them for a dense grid is wasteful,
  // and toBlob is awaited per cell anyway.
  const canvas = document.createElement('canvas');
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  const slices: SlicedImage[] = [];
  const total = rows * cols;
  const hasCustomOrder = frameOrder && frameOrder.length === total;

  for (let slotIndex = 0; slotIndex < total; slotIndex++) {
    if (signal?.aborted) {
      // Caller moved on; drop what we produced so far rather than leak it.
      releaseSlices(slices);
      return [];
    }

    const sourceId = hasCustomOrder ? frameOrder[slotIndex] : slotIndex;
    const srcY = Math.floor(sourceId / cols);
    const srcX = sourceId % cols;
    const outY = Math.floor(slotIndex / cols);
    const outX = slotIndex % cols;

    ctx.clearRect(0, 0, outputWidth, outputHeight);

    if (format === 'jpg') {
      // JPEG has no alpha; without this transparent pixels turn black.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outputWidth, outputHeight);
    }

    const offset = offsets?.[sourceId];
    const dx = Math.round(offset?.x ?? 0);
    const dy = Math.round(offset?.y ?? 0);

    // Draw the full sheet shifted so the cell's origin lands at (dx, dy).
    // This samples beyond the nominal cell boundary when a sprite was cut
    // off at an edge, while the canvas clips cleanly to outputWidth×outputHeight.
    ctx.drawImage(
      img,
      -(srcX * cellWidth + trimX) + dx,
      -(srcY * cellHeight + trimY) + dy,
    );
    applyEraserStrokes(
      ctx,
      masks?.[sourceId],
      format === 'jpg' ? '#ffffff' : undefined,
    );

    const blob = await canvasToBlob(canvas, mimeType);
    if (!blob) continue;

    slices.push({
      id: sourceId,
      url: URL.createObjectURL(blob),
      blob,
      fileName: `slice_${outY}_${outX}${ext}`,
    });
  }

  if (signal?.aborted) {
    releaseSlices(slices);
    return [];
  }

  return slices;
};

export const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode this image file.'));
    img.src = src;
  });

const canvasToBlob = (
  canvas: HTMLCanvasElement,
  mimeType: string,
): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, mimeType, 0.9));

export const downloadAsZip = async (
  images: SlicedImage[],
  zipName: string = 'sprites.zip',
) => {
  const zip = new JSZip();
  const folder = zip.folder('slices');

  if (!folder) return;

  images.forEach((img) => {
    folder.file(img.fileName, img.blob);
  });

  const content = await zip.generateAsync({ type: 'blob' });

  // Handle different export patterns for file-saver
  const save = (FileSaver as any).saveAs || FileSaver;
  save(content, zipName);
};

/**
 * Rebuilds a single composite sprite sheet with all grid, trim, per-cell
 * offset and eraser edits applied, then triggers a download. Each cell is
 * rendered on its own scratch canvas first so eraser strokes never bleed into
 * neighbouring cells.
 */
export const downloadSpriteSheet = async (
  imageSrc: string,
  rows: number,
  cols: number,
  format: OutputFormat,
  trimX: number = 0,
  trimY: number = 0,
  offsets?: CellOffsets,
  masks?: CellMasks,
  fileName: string = 'spritesheet.png',
  frameOrder?: number[],
): Promise<void> => {
  if (!rows || rows < 1 || !cols || cols < 1) return;

  const img = await loadImage(imageSrc);
  const { cellWidth, cellHeight, outputWidth, outputHeight } = getSliceGeometry(
    img.width,
    img.height,
    rows,
    cols,
    trimX,
    trimY,
  );
  if (outputWidth <= 0 || outputHeight <= 0) return;

  const sheetCanvas = document.createElement('canvas');
  sheetCanvas.width = cols * outputWidth;
  sheetCanvas.height = rows * outputHeight;
  const sheetCtx = sheetCanvas.getContext('2d');
  if (!sheetCtx) throw new Error('Could not create canvas for sprite sheet.');

  const cellCanvas = document.createElement('canvas');
  cellCanvas.width = outputWidth;
  cellCanvas.height = outputHeight;
  const cellCtx = cellCanvas.getContext('2d');
  if (!cellCtx) throw new Error('Could not create canvas for sprite cell.');

  const fillColor = format === 'jpg' ? '#ffffff' : undefined;
  if (fillColor) {
    sheetCtx.fillStyle = fillColor;
    sheetCtx.fillRect(0, 0, sheetCanvas.width, sheetCanvas.height);
  }

  const total = rows * cols;
  const hasCustomOrder = frameOrder && frameOrder.length === total;

  for (let slotIndex = 0; slotIndex < total; slotIndex++) {
    const sourceId = hasCustomOrder ? frameOrder[slotIndex] : slotIndex;
    const srcY = Math.floor(sourceId / cols);
    const srcX = sourceId % cols;
    const outY = Math.floor(slotIndex / cols);
    const outX = slotIndex % cols;

    cellCtx.clearRect(0, 0, outputWidth, outputHeight);
    if (fillColor) {
      cellCtx.fillStyle = fillColor;
      cellCtx.fillRect(0, 0, outputWidth, outputHeight);
    }

    const offset = offsets?.[sourceId];
    const dx = Math.round(offset?.x ?? 0);
    const dy = Math.round(offset?.y ?? 0);

    cellCtx.drawImage(
      img,
      -(srcX * cellWidth + trimX) + dx,
      -(srcY * cellHeight + trimY) + dy,
    );
    applyEraserStrokes(cellCtx, masks?.[sourceId], fillColor);

    sheetCtx.drawImage(cellCanvas, outX * outputWidth, outY * outputHeight);
  }

  const mimeType = format === 'png' ? 'image/png' : 'image/jpeg';
  const blob = await canvasToBlob(sheetCanvas, mimeType);
  if (!blob) throw new Error('Could not encode sprite sheet.');

  const save = (FileSaver as any).saveAs || FileSaver;
  save(blob, fileName);
};