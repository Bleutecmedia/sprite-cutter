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

interface ContentBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  outputWidth: number;
  outputHeight: number;
}

/**
 * Measures the bounding box of visible sprite pixels in a single cell at its
 * current offset (after eraser strokes), supporting both transparent sheets
 * and opaque sheets with a uniform corner background.
 */
const getCellContentBounds = (
  img: HTMLImageElement,
  row: number,
  col: number,
  cellWidth: number,
  cellHeight: number,
  trimX: number,
  trimY: number,
  currentOffset: CellOffset = { x: 0, y: 0 },
  strokes?: EraserStroke[],
  scratchCanvas?: HTMLCanvasElement,
): ContentBounds | null => {
  const outputWidth = Math.max(0, cellWidth - trimX * 2);
  const outputHeight = Math.max(0, cellHeight - trimY * 2);
  if (outputWidth <= 0 || outputHeight <= 0) return null;

  const canvas = scratchCanvas ?? document.createElement('canvas');
  if (canvas.width !== outputWidth) canvas.width = outputWidth;
  if (canvas.height !== outputHeight) canvas.height = outputHeight;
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

  return { minX, maxX, minY, maxY, outputWidth, outputHeight };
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
  const bounds = getCellContentBounds(
    img,
    row,
    col,
    cellWidth,
    cellHeight,
    trimX,
    trimY,
    currentOffset,
    strokes,
  );
  if (!bounds) return null;

  const contentCenterX = (bounds.minX + bounds.maxX + 1) / 2;
  const contentCenterY = (bounds.minY + bounds.maxY + 1) / 2;

  return {
    x: Math.round(currentOffset.x + (bounds.outputWidth / 2 - contentCenterX)),
    y: Math.round(currentOffset.y + (bounds.outputHeight / 2 - contentCenterY)),
  };
};

export type AutoAlignMode = 'center' | 'bottom';

/**
 * Computes per-cell offsets for a batch of frames using visible sprite bounds:
 * - 'center': centers each sprite horizontally and vertically inside its frame.
 * - 'bottom': centers each sprite horizontally and aligns all sprites' bottom
 *   edges (feet) to a shared baseline centered on the tallest sprite in the batch.
 */
export const computeAutoAlignOffsets = (
  img: HTMLImageElement,
  rows: number,
  cols: number,
  trimX: number,
  trimY: number,
  mode: AutoAlignMode,
  targetIds: number[],
  currentOffsets: CellOffsets = {},
  masks: CellMasks = {},
): CellOffsets => {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  const { cellWidth, cellHeight, outputWidth, outputHeight } = getSliceGeometry(
    imgW,
    imgH,
    rows,
    cols,
    trimX,
    trimY,
  );
  if (outputWidth <= 0 || outputHeight <= 0 || targetIds.length === 0) {
    return {};
  }

  const maxOffsetX = Math.max(0, outputWidth - 1);
  const maxOffsetY = Math.max(0, outputHeight - 1);
  const clamp = (v: number, limit: number) =>
    Math.max(-limit, Math.min(limit, v));

  const scratch = document.createElement('canvas');
  scratch.width = outputWidth;
  scratch.height = outputHeight;

  const measured: Array<{
    id: number;
    current: CellOffset;
    bounds: ContentBounds;
  }> = [];

  for (const id of targetIds) {
    const row = Math.floor(id / cols);
    const col = id % cols;
    const current = currentOffsets[id] ?? { x: 0, y: 0 };
    const bounds = getCellContentBounds(
      img,
      row,
      col,
      cellWidth,
      cellHeight,
      trimX,
      trimY,
      current,
      masks[id],
      scratch,
    );
    if (bounds) {
      measured.push({ id, current, bounds });
    }
  }

  if (measured.length === 0) return {};

  // For baseline alignment, place the shared ground line so the tallest sprite
  // in the group sits vertically centered (equal top/bottom breathing room),
  // while shorter sprites stand on that exact same baseline.
  const maxSpriteHeight = measured.reduce(
    (max, item) => Math.max(max, item.bounds.maxY - item.bounds.minY + 1),
    0,
  );
  const sharedBaselineY = Math.min(
    outputHeight,
    Math.round((outputHeight + maxSpriteHeight) / 2),
  );

  const updates: CellOffsets = {};
  for (const { id, current, bounds } of measured) {
    const contentCenterX = (bounds.minX + bounds.maxX + 1) / 2;
    const nextX = clamp(
      Math.round(current.x + (outputWidth / 2 - contentCenterX)),
      maxOffsetX,
    );

    const rawNextY =
      mode === 'center'
        ? current.y + (outputHeight / 2 - (bounds.minY + bounds.maxY + 1) / 2)
        : current.y + (sharedBaselineY - (bounds.maxY + 1));

    const nextY = clamp(Math.round(rawNextY), maxOffsetY);
    updates[id] = { x: nextX, y: nextY };
  }

  return updates;
};

/**
 * Aligns each target cell's visible sprite so its horizontal center (X) and
 * bottom edge (baseline/feet Y) match the visible sprite in `referenceId`
 * at its current offset.
 */
export const computeMatchReferenceOffsets = (
  img: HTMLImageElement,
  rows: number,
  cols: number,
  trimX: number,
  trimY: number,
  referenceId: number,
  targetIds: number[],
  currentOffsets: CellOffsets = {},
  masks: CellMasks = {},
): CellOffsets => {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  const { cellWidth, cellHeight, outputWidth, outputHeight } = getSliceGeometry(
    imgW,
    imgH,
    rows,
    cols,
    trimX,
    trimY,
  );
  if (outputWidth <= 0 || outputHeight <= 0 || targetIds.length === 0) {
    return {};
  }

  const maxOffsetX = Math.max(0, outputWidth - 1);
  const maxOffsetY = Math.max(0, outputHeight - 1);
  const clamp = (v: number, limit: number) =>
    Math.max(-limit, Math.min(limit, v));

  const scratch = document.createElement('canvas');
  scratch.width = outputWidth;
  scratch.height = outputHeight;

  const refRow = Math.floor(referenceId / cols);
  const refCol = referenceId % cols;
  const refOffset = currentOffsets[referenceId] ?? { x: 0, y: 0 };
  const refBounds = getCellContentBounds(
    img,
    refRow,
    refCol,
    cellWidth,
    cellHeight,
    trimX,
    trimY,
    refOffset,
    masks[referenceId],
    scratch,
  );
  if (!refBounds) return {};

  const refCenterX = (refBounds.minX + refBounds.maxX + 1) / 2;
  const refBottomY = refBounds.maxY + 1;

  const updates: CellOffsets = {};
  for (const id of targetIds) {
    if (id === referenceId) continue;
    const row = Math.floor(id / cols);
    const col = id % cols;
    const current = currentOffsets[id] ?? { x: 0, y: 0 };
    const bounds = getCellContentBounds(
      img,
      row,
      col,
      cellWidth,
      cellHeight,
      trimX,
      trimY,
      current,
      masks[id],
      scratch,
    );
    if (!bounds) continue;

    const contentCenterX = (bounds.minX + bounds.maxX + 1) / 2;
    const nextX = clamp(
      Math.round(current.x + (refCenterX - contentCenterX)),
      maxOffsetX,
    );
    const nextY = clamp(
      Math.round(current.y + (refBottomY - (bounds.maxY + 1))),
      maxOffsetY,
    );
    updates[id] = { x: nextX, y: nextY };
  }

  return updates;
};

const detectAxisCount = (
  counts: Uint32Array,
  length: number,
  maxGrid: number,
): number => {
  let activeSum = 0;
  let activeLines = 0;
  for (let i = 0; i < length; i++) {
    if (counts[i] > 0) {
      activeSum += counts[i];
      activeLines++;
    }
  }
  if (activeLines === 0) return 1;

  const activeMean = activeSum / activeLines;
  const minCellMass = activeMean * 0.5;
  const maxCandidate = Math.min(maxGrid, Math.floor(length / 8));
  if (maxCandidate < 2) return 1;

  let best = 1;

  for (let n = 2; n <= maxCandidate; n++) {
    let allOccupied = true;
    for (let c = 0; c < n; c++) {
      const start = Math.round((c * length) / n);
      const end = Math.round(((c + 1) * length) / n);
      let cellMass = 0;
      for (let i = start; i < end; i++) {
        cellMass += counts[i];
      }
      if (cellMass < minCellMass) {
        allOccupied = false;
        break;
      }
    }
    if (!allOccupied) continue;

    let seamRatioSum = 0;
    let maxSeamRatio = 0;
    for (let k = 1; k < n; k++) {
      const pos = Math.round((k * length) / n);
      const lo = Math.max(0, pos - 1);
      const hi = Math.min(length - 1, pos + 1);
      let minCount = counts[pos];
      for (let p = lo; p <= hi; p++) {
        if (counts[p] < minCount) minCount = counts[p];
      }
      const ratio = minCount / activeMean;
      seamRatioSum += ratio;
      if (ratio > maxSeamRatio) maxSeamRatio = ratio;
    }

    const avgSeamRatio = seamRatioSum / (n - 1);
    if (avgSeamRatio <= 0.04 && maxSeamRatio <= 0.12) {
      best = n;
    }
  }

  return best;
};

/**
 * Estimates the uniform grid dimensions (`rows`, `cols`) of a sprite sheet by
 * projecting visible foreground pixels onto the X and Y axes and finding the
 * finest uniform split whose internal cut lines pass through empty gaps while
 * keeping every slice occupied.
 *
 * Returns `null` when no clear multi-frame grid can be detected (e.g. opaque
 * textured backgrounds or a single-frame image).
 */
export const detectSpriteGrid = (
  img: HTMLImageElement,
  maxGrid: number = 50,
): { rows: number; cols: number } | null => {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return null;

  const maxDim = 1024;
  const scale = Math.min(1, maxDim / Math.max(imgW, imgH));
  const w = Math.max(1, Math.round(imgW * scale));
  const h = Math.max(1, Math.round(imgH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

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
  if (!hasAlpha) {
    const corners = [
      0,
      (w - 1) * 4,
      (h - 1) * w * 4,
      ((h - 1) * w + (w - 1)) * 4,
    ];
    let hasUniformBg = false;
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

  const colCounts = new Uint32Array(w);
  const rowCounts = new Uint32Array(h);
  let totalForeground = 0;

  for (let y = 0; y < h; y++) {
    const rowOffset = y * w * 4;
    for (let x = 0; x < w; x++) {
      const idx = rowOffset + x * 4;
      const isContent = hasAlpha
        ? data[idx + 3] > 16
        : Math.abs(data[idx] - bgR) +
            Math.abs(data[idx + 1] - bgG) +
            Math.abs(data[idx + 2] - bgB) >
          36;
      if (isContent) {
        colCounts[x]++;
        rowCounts[y]++;
        totalForeground++;
      }
    }
  }

  if (totalForeground === 0) return null;

  const cols = detectAxisCount(colCounts, w, maxGrid);
  const rows = detectAxisCount(rowCounts, h, maxGrid);

  if (rows <= 1 && cols <= 1) return null;

  return { rows, cols };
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