import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignEndHorizontal,
  ArrowLeftRight,
  Check,
  Crosshair,
  Eraser,
  Focus,
  Grid,
  MousePointerClick,
  Move,
  RotateCcw,
  Target,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  CellMasks,
  CellOffset,
  CellOffsets,
  EraserStroke,
  OutputFormat,
  Translations,
} from '../types';
import {
  AutoAlignMode,
  SliceGeometry,
  applyEraserStrokes,
  computeAutoAlignOffsets,
  computeCellSnapOffset,
  computeMatchReferenceOffsets,
} from '../utils/imageProcessing';

interface SlicePreviewProps {
  imageSrc: string;
  imageName?: string;
  imageSize: { width: number; height: number } | null;
  geometry: SliceGeometry | null;
  rows: number;
  cols: number;
  maxGrid: number;
  trimX: number;
  trimY: number;
  format: OutputFormat;
  offsets: CellOffsets;
  masks: CellMasks;
  frameOrder: number[];
  selectedFrames: number[];
  canUndoMask: boolean;
  onChangeOffset: (id: number, offset: CellOffset) => void;
  onChangeOffsets: (updates: CellOffsets) => void;
  onResetOffsets: () => void;
  onAddStroke: (id: number, stroke: EraserStroke) => void;
  onUndoStroke: () => void;
  onClearMasks: () => void;
  onReorderFrame: (fromSlot: number, toSlot: number) => void;
  onResetOrder: () => void;
  onToggleSelectFrame: (id: number, shiftKey: boolean) => void;
  onSetFrameSelected: (id: number, selected: boolean) => void;
  onSelectRow: (row: number, additive: boolean) => void;
  onSelectAllFrames: () => void;
  onClearSelection: () => void;
  texts: Translations;
}

type PreviewTool = 'move' | 'erase' | 'select' | 'reorder';

interface DragState {
  id: number;
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  lastX: number;
  lastY: number;
  scaleX: number;
  scaleY: number;
  maxOffsetX: number;
  maxOffsetY: number;
  snapTarget: CellOffset | null;
}

interface EraseState {
  id: number;
  pointerId: number;
  stroke: EraserStroke;
}

interface SelectDragState {
  pointerId: number;
  paintValue: boolean;
  lastId: number;
}

interface ReorderDragState {
  pointerId: number;
  fromSlot: number;
  overSlot: number;
}

const moveSlot = (order: number[], from: number, to: number): number[] => {
  if (from === to) return order;
  const next = [...order];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
};

const SNAP_SCREEN_PX = 8;
const ZOOM_STEPS = [1, 1.5, 2, 3, 4, 6, 8] as const;
const BRUSH_SIZES = [4, 8, 16, 32, 64] as const;

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const formatSigned = (n: number) => (n > 0 ? `+${n}` : `${n}`);

interface ErasedCellCanvasProps {
  img: HTMLImageElement | null;
  row: number;
  col: number;
  geometry: SliceGeometry;
  trimX: number;
  trimY: number;
  offset: CellOffset;
  strokes: EraserStroke[];
  format: OutputFormat;
  pixelated: boolean;
}

/**
 * Renders one cell on a small canvas matching the exact export pipeline
 * (offset + eraser strokes) so erased pixels preview live at 60fps.
 */
const ErasedCellCanvas: React.FC<ErasedCellCanvasProps> = ({
  img,
  row,
  col,
  geometry,
  trimX,
  trimY,
  offset,
  strokes,
  format,
  pixelated,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !img) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { cellWidth, cellHeight, outputWidth, outputHeight } = geometry;
    ctx.clearRect(0, 0, outputWidth, outputHeight);
    if (format === 'jpg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outputWidth, outputHeight);
    }
    ctx.drawImage(
      img,
      -(col * cellWidth + trimX) + Math.round(offset.x),
      -(row * cellHeight + trimY) + Math.round(offset.y),
    );
    applyEraserStrokes(ctx, strokes, format === 'jpg' ? '#ffffff' : undefined);
  }, [img, row, col, geometry, trimX, trimY, offset.x, offset.y, strokes, format]);

  return (
    <canvas
      ref={canvasRef}
      width={geometry.outputWidth}
      height={geometry.outputHeight}
      style={pixelated ? { imageRendering: 'pixelated' } : undefined}
      className="w-full h-full block pointer-events-none select-none"
    />
  );
};

/**
 * Interactive grid preview. Each cell can be dragged (or nudged with arrow
 * keys) to center its sprite inside its frame, sampling from the full sprite
 * sheet so parts cut off by a cell edge can be pulled back into view.
 */
const SlicePreview: React.FC<SlicePreviewProps> = ({
  imageSrc,
  imageName,
  imageSize,
  geometry,
  rows,
  cols,
  maxGrid,
  trimX,
  trimY,
  format,
  offsets,
  masks,
  frameOrder,
  selectedFrames,
  canUndoMask,
  onChangeOffset,
  onChangeOffsets,
  onResetOffsets,
  onAddStroke,
  onUndoStroke,
  onClearMasks,
  onReorderFrame,
  onResetOrder,
  onToggleSelectFrame,
  onSetFrameSelected,
  onSelectRow,
  onSelectAllFrames,
  onClearSelection,
  texts,
}) => {
  const [tool, setTool] = useState<PreviewTool>('move');
  const [brushSize, setBrushSize] = useState<number>(8);
  const [showGuides, setShowGuides] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [baseSize, setBaseSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [liveDrag, setLiveDrag] = useState<{
    id: number;
    x: number;
    y: number;
    snappedX: boolean;
    snappedY: boolean;
  } | null>(null);
  const [liveErase, setLiveErase] = useState<{
    id: number;
    stroke: EraserStroke;
  } | null>(null);
  const [brushCursor, setBrushCursor] = useState<{
    x: number;
    y: number;
    diameterPx: number;
  } | null>(null);
  const [liveReorder, setLiveReorder] = useState<{
    fromSlot: number;
    overSlot: number;
  } | null>(null);
  const [referenceId, setReferenceId] = useState<number | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const eraseRef = useRef<EraseState | null>(null);
  const selectDragRef = useRef<SelectDragState | null>(null);
  const reorderRef = useRef<ReorderDragState | null>(null);
  const selectedSet = useMemo(() => new Set(selectedFrames), [selectedFrames]);

  useEffect(() => {
    setZoom(1);
    setBaseSize(null);
    setReferenceId(null);
  }, [imageSrc]);

  useEffect(() => {
    setReferenceId(null);
  }, [rows, cols]);

  const applyZoom = (nextZoom: number) => {
    const clamped = clamp(
      nextZoom,
      ZOOM_STEPS[0],
      ZOOM_STEPS[ZOOM_STEPS.length - 1],
    );
    if (clamped === 1) {
      setZoom(1);
      setBaseSize(null);
      return;
    }
    if (zoom === 1 && imgRef.current) {
      const rect = imgRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBaseSize({ width: rect.width, height: rect.height });
      }
    }
    setZoom(clamped);
  };

  const stepZoom = (direction: 1 | -1) => {
    if (direction === 1) {
      const next = ZOOM_STEPS.find((z) => z > zoom) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      applyZoom(next);
    } else {
      const prev = [...ZOOM_STEPS].reverse().find((z) => z < zoom) ?? ZOOM_STEPS[0];
      applyZoom(prev);
    }
  };

  const handleAutoAlign = (mode: AutoAlignMode) => {
    const img = imgRef.current;
    if (!img || !geometry) return;
    const total = gridRows * gridCols;
    const targetIds =
      selectedFrames.length > 0
        ? selectedFrames
        : Array.from({ length: total }, (_, i) => i);
    const updates = computeAutoAlignOffsets(
      img,
      gridRows,
      gridCols,
      trimX,
      trimY,
      mode,
      targetIds,
      offsets,
      masks,
    );
    if (Object.keys(updates).length > 0) {
      onChangeOffsets(updates);
    }
  };

  const handleMatchReference = () => {
    const img = imgRef.current;
    if (!img || !geometry || referenceId === null) return;
    const total = gridRows * gridCols;
    const targetIds =
      selectedFrames.length > 0
        ? selectedFrames
        : Array.from({ length: total }, (_, i) => i);
    const updates = computeMatchReferenceOffsets(
      img,
      gridRows,
      gridCols,
      trimX,
      trimY,
      referenceId,
      targetIds,
      offsets,
      masks,
    );
    if (Object.keys(updates).length > 0) {
      onChangeOffsets(updates);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    stepZoom(e.deltaY < 0 ? 1 : -1);
  };

  const gridRows = clamp(rows, 1, maxGrid);
  const gridCols = clamp(cols, 1, maxGrid);
  const totalCells = gridRows * gridCols;
  const baseOrder = useMemo(
    () =>
      frameOrder.length === totalCells
        ? frameOrder
        : Array.from({ length: totalCells }, (_, i) => i),
    [frameOrder, totalCells],
  );
  const displayOrder = useMemo(
    () =>
      liveReorder
        ? moveSlot(baseOrder, liveReorder.fromSlot, liveReorder.overSlot)
        : baseOrder,
    [baseOrder, liveReorder],
  );
  const referenceSlotIndex =
    referenceId !== null ? baseOrder.indexOf(referenceId) : -1;
  const hasReordered = useMemo(
    () => baseOrder.some((srcId, slot) => srcId !== slot),
    [baseOrder],
  );
  const hasOffsets = Object.keys(offsets).length > 0;
  const hasMasks = Object.keys(masks).length > 0;

  const getActiveOffset = (id: number): CellOffset => {
    if (liveDrag && liveDrag.id === id) {
      return { x: liveDrag.x, y: liveDrag.y };
    }
    return offsets[id] ?? { x: 0, y: 0 };
  };

  const toFramePoint = (
    e: React.PointerEvent<HTMLDivElement>,
  ): { x: number; y: number; gridX: number; gridY: number; diameterPx: number } | null => {
    if (!geometry || geometry.cellWidth <= 0 || geometry.cellHeight <= 0 || !gridRef.current) {
      return null;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const gridRect = gridRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || gridRect.width <= 0) return null;
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const x = (localX / rect.width) * geometry.cellWidth - trimX;
    const y = (localY / rect.height) * geometry.cellHeight - trimY;
    const diameterPx = Math.max(6, (brushSize / geometry.cellWidth) * rect.width);
    return {
      x,
      y,
      gridX: e.clientX - gridRect.left,
      gridY: e.clientY - gridRect.top,
      diameterPx,
    };
  };

  const handlePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    slotIndex: number,
    id: number,
  ) => {
    if (e.button !== 0 || !imageSize || !geometry || !gridRef.current) return;
    if (geometry.outputWidth <= 0 || geometry.outputHeight <= 0) return;

    if (tool === 'reorder') {
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.focus();
      reorderRef.current = {
        pointerId: e.pointerId,
        fromSlot: slotIndex,
        overSlot: slotIndex,
      };
      setLiveReorder({ fromSlot: slotIndex, overSlot: slotIndex });
      return;
    }

    if (tool === 'select') {
      if (e.shiftKey) {
        onToggleSelectFrame(id, true);
        return;
      }
      const paintValue = !selectedSet.has(id);
      onToggleSelectFrame(id, false);
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.focus();
      selectDragRef.current = {
        pointerId: e.pointerId,
        paintValue,
        lastId: id,
      };
      return;
    }

    if (tool === 'erase') {
      const pt = toFramePoint(e);
      if (!pt) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const stroke: EraserStroke = {
        size: brushSize,
        points: [{ x: pt.x, y: pt.y }],
      };
      eraseRef.current = { id, pointerId: e.pointerId, stroke };
      setLiveErase({ id, stroke });
      setBrushCursor({
        x: pt.gridX,
        y: pt.gridY,
        diameterPx: pt.diameterPx,
      });
      return;
    }

    const rect = gridRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    setReferenceId(id);

    const current = offsets[id] ?? { x: 0, y: 0 };
    const row = Math.floor(id / gridCols);
    const col = id % gridCols;
    const maxOffsetX = Math.max(0, geometry.outputWidth - 1);
    const maxOffsetY = Math.max(0, geometry.outputHeight - 1);

    const rawSnap = imgRef.current
      ? computeCellSnapOffset(
          imgRef.current,
          row,
          col,
          geometry.cellWidth,
          geometry.cellHeight,
          trimX,
          trimY,
          current,
          masks[id],
        )
      : null;
    const snapTarget = rawSnap
      ? {
          x: clamp(rawSnap.x, -maxOffsetX, maxOffsetX),
          y: clamp(rawSnap.y, -maxOffsetY, maxOffsetY),
        }
      : null;

    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();

    dragRef.current = {
      id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: current.x,
      originY: current.y,
      lastX: current.x,
      lastY: current.y,
      scaleX: imageSize.width / rect.width,
      scaleY: imageSize.height / rect.height,
      maxOffsetX,
      maxOffsetY,
      snapTarget,
    };
    setLiveDrag({
      id,
      x: current.x,
      y: current.y,
      snappedX: Boolean(snapTarget && current.x === snapTarget.x),
      snappedY: Boolean(snapTarget && current.y === snapTarget.y),
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tool === 'reorder') {
      const reorder = reorderRef.current;
      if (!reorder || reorder.pointerId !== e.pointerId || !gridRef.current) {
        return;
      }
      const rect = gridRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const col = clamp(
        Math.floor(((e.clientX - rect.left) / rect.width) * gridCols),
        0,
        gridCols - 1,
      );
      const row = clamp(
        Math.floor(((e.clientY - rect.top) / rect.height) * gridRows),
        0,
        gridRows - 1,
      );
      const overSlot = row * gridCols + col;
      if (overSlot !== reorder.overSlot) {
        reorder.overSlot = overSlot;
        setLiveReorder({ fromSlot: reorder.fromSlot, overSlot });
      }
      return;
    }

    if (tool === 'select') {
      const sel = selectDragRef.current;
      if (!sel || sel.pointerId !== e.pointerId || !gridRef.current) return;
      const rect = gridRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const col = clamp(
        Math.floor(((e.clientX - rect.left) / rect.width) * gridCols),
        0,
        gridCols - 1,
      );
      const row = clamp(
        Math.floor(((e.clientY - rect.top) / rect.height) * gridRows),
        0,
        gridRows - 1,
      );
      const hoveredSlot = row * gridCols + col;
      const hoveredId = baseOrder[hoveredSlot] ?? hoveredSlot;
      if (hoveredId !== sel.lastId) {
        sel.lastId = hoveredId;
        onSetFrameSelected(hoveredId, sel.paintValue);
      }
      return;
    }

    if (tool === 'erase') {
      const pt = toFramePoint(e);
      if (pt) {
        setBrushCursor({
          x: pt.gridX,
          y: pt.gridY,
          diameterPx: pt.diameterPx,
        });
      }
      const erase = eraseRef.current;
      if (!erase || erase.pointerId !== e.pointerId || !pt) return;
      const last = erase.stroke.points[erase.stroke.points.length - 1];
      if (
        !last ||
        Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.5
      ) {
        const nextStroke: EraserStroke = {
          size: erase.stroke.size,
          points: [...erase.stroke.points, { x: pt.x, y: pt.y }],
        };
        erase.stroke = nextStroke;
        setLiveErase({ id: erase.id, stroke: nextStroke });
      }
      return;
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    let nextX = clamp(
      Math.round(drag.originX + (e.clientX - drag.startX) * drag.scaleX),
      -drag.maxOffsetX,
      drag.maxOffsetX,
    );
    let nextY = clamp(
      Math.round(drag.originY + (e.clientY - drag.startY) * drag.scaleY),
      -drag.maxOffsetY,
      drag.maxOffsetY,
    );

    let snappedX = false;
    let snappedY = false;

    // Magnetic snap to the center guidelines when guides are visible (hold Alt
    // to bypass snapping for freehand placement, matching GIMP/Figma).
    if (showGuides && drag.snapTarget && !e.altKey) {
      const thresholdX = Math.max(4, Math.round(SNAP_SCREEN_PX * drag.scaleX));
      const thresholdY = Math.max(4, Math.round(SNAP_SCREEN_PX * drag.scaleY));
      if (Math.abs(nextX - drag.snapTarget.x) <= thresholdX) {
        nextX = drag.snapTarget.x;
        snappedX = true;
      }
      if (Math.abs(nextY - drag.snapTarget.y) <= thresholdY) {
        nextY = drag.snapTarget.y;
        snappedY = true;
      }
    }

    drag.lastX = nextX;
    drag.lastY = nextY;

    setLiveDrag((prev) =>
      prev &&
      prev.id === drag.id &&
      prev.x === nextX &&
      prev.y === nextY &&
      prev.snappedX === snappedX &&
      prev.snappedY === snappedY
        ? prev
        : { id: drag.id, x: nextX, y: nextY, snappedX, snappedY },
    );
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const reorder = reorderRef.current;
    if (reorder && reorder.pointerId === e.pointerId) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const { fromSlot, overSlot } = reorder;
      reorderRef.current = null;
      setLiveReorder(null);
      if (fromSlot !== overSlot) {
        onReorderFrame(fromSlot, overSlot);
      }
      return;
    }

    const sel = selectDragRef.current;
    if (sel && sel.pointerId === e.pointerId) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      selectDragRef.current = null;
      return;
    }

    const erase = eraseRef.current;
    if (erase && erase.pointerId === e.pointerId) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const committed = erase.stroke;
      const cellId = erase.id;
      eraseRef.current = null;
      setLiveErase(null);
      if (committed.points.length > 0) {
        onAddStroke(cellId, committed);
      }
      return;
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const finalX = drag.lastX;
    const finalY = drag.lastY;

    dragRef.current = null;
    setLiveDrag(null);

    if (finalX !== drag.originX || finalY !== drag.originY) {
      onChangeOffset(drag.id, { x: finalX, y: finalY });
    }
  };

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>,
    id: number,
  ) => {
    if (!geometry || geometry.outputWidth <= 0 || geometry.outputHeight <= 0) {
      return;
    }

    setReferenceId(id);
    const current = offsets[id] ?? { x: 0, y: 0 };
    const step = e.shiftKey ? 5 : 1;
    const maxOffsetX = Math.max(0, geometry.outputWidth - 1);
    const maxOffsetY = Math.max(0, geometry.outputHeight - 1);

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onChangeOffset(id, {
        x: clamp(current.x - step, -maxOffsetX, maxOffsetX),
        y: current.y,
      });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onChangeOffset(id, {
        x: clamp(current.x + step, -maxOffsetX, maxOffsetX),
        y: current.y,
      });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      onChangeOffset(id, {
        x: current.x,
        y: clamp(current.y - step, -maxOffsetY, maxOffsetY),
      });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      onChangeOffset(id, {
        x: current.x,
        y: clamp(current.y + step, -maxOffsetY, maxOffsetY),
      });
    } else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') {
      if (current.x !== 0 || current.y !== 0) {
        e.preventDefault();
        onChangeOffset(id, { x: 0, y: 0 });
      }
    }
  };

  const canRenderShifted =
    Boolean(imageSize) &&
    Boolean(geometry) &&
    (geometry?.cellWidth ?? 0) > 0 &&
    (geometry?.cellHeight ?? 0) > 0 &&
    (geometry?.outputWidth ?? 0) > 0 &&
    (geometry?.outputHeight ?? 0) > 0;

  return (
    <section className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
      <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold text-gray-900 flex items-center gap-2">
            <Grid size={18} className="text-indigo-600" />
            {texts.slicePreview}
          </h2>

          <div className="flex flex-wrap items-center gap-1.5">
            <div
              role="group"
              aria-label={texts.slicePreview}
              className="inline-flex items-center rounded-lg border border-gray-200 bg-gray-50 p-0.5"
            >
              <button
                type="button"
                onClick={() => {
                  setTool('move');
                  setBrushCursor(null);
                }}
                aria-pressed={tool === 'move'}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  tool === 'move'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <Move size={13} />
                {texts.toolMove}
              </button>
              <button
                type="button"
                onClick={() => setTool('erase')}
                aria-pressed={tool === 'erase'}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  tool === 'erase'
                    ? 'bg-white text-rose-700 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <Eraser size={13} />
                {texts.toolErase}
              </button>
              <button
                type="button"
                onClick={() => {
                  setTool('select');
                  setBrushCursor(null);
                }}
                aria-pressed={tool === 'select'}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  tool === 'select'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <MousePointerClick size={13} />
                {texts.toolSelect}
              </button>
              <button
                type="button"
                onClick={() => {
                  setTool('reorder');
                  setBrushCursor(null);
                }}
                aria-pressed={tool === 'reorder'}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  tool === 'reorder'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <ArrowLeftRight size={13} />
                {texts.toolReorder}
              </button>
            </div>

            {tool === 'move' && geometry && (
              <div className="inline-flex items-center rounded-lg border border-gray-200 bg-gray-50 p-0.5">
                <button
                  type="button"
                  onClick={() => handleAutoAlign('center')}
                  title={texts.autoCenterHint}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-gray-700 hover:text-indigo-700 hover:bg-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  <Focus size={13} />
                  {texts.autoCenter}
                </button>
                <button
                  type="button"
                  onClick={() => handleAutoAlign('bottom')}
                  title={texts.alignBottomHint}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-gray-700 hover:text-indigo-700 hover:bg-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  <AlignEndHorizontal size={13} />
                  {texts.alignBottom}
                </button>
                {referenceSlotIndex !== -1 && (
                  <button
                    type="button"
                    onClick={handleMatchReference}
                    title={texts.matchReferenceHint}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                  >
                    <Target size={13} />
                    {texts.matchReference} #{referenceSlotIndex + 1}
                  </button>
                )}
              </div>
            )}

            {(tool === 'select' || selectedFrames.length > 0) && (
              <div className="inline-flex items-center gap-1">
                {selectedFrames.length > 0 && (
                  <span className="text-xs font-semibold text-indigo-700 bg-indigo-50 px-2 py-1 rounded-lg border border-indigo-200">
                    {selectedFrames.length} / {gridRows * gridCols} {texts.selectedCount}
                  </span>
                )}
                {tool === 'select' && selectedFrames.length < gridRows * gridCols && (
                  <button
                    type="button"
                    onClick={onSelectAllFrames}
                    className="px-2 py-1 rounded-lg text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  >
                    {texts.selectAll}
                  </button>
                )}
                {selectedFrames.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearSelection}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  >
                    <X size={13} />
                    {texts.clearSelection}
                  </button>
                )}
              </div>
            )}

            {tool === 'erase' && (
              <div
                role="group"
                aria-label={texts.brushSize}
                className="inline-flex items-center rounded-lg border border-gray-200 bg-gray-50 p-0.5"
              >
                {BRUSH_SIZES.map((size) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => setBrushSize(size)}
                    aria-pressed={brushSize === size}
                    className={`px-1.5 py-0.5 rounded-md text-xs font-mono transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                      brushSize === size
                        ? 'bg-white text-rose-700 shadow-sm font-semibold'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    {size}
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuides((v) => !v)}
              aria-pressed={showGuides}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                showGuides
                  ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                  : 'bg-gray-100 text-gray-600 border border-transparent hover:text-gray-900'
              }`}
            >
              <Crosshair size={13} />
              {texts.centerGuides}
            </button>

            <div className="inline-flex items-center rounded-lg border border-gray-200 bg-gray-50 p-0.5">
              <button
                type="button"
                onClick={() => stepZoom(-1)}
                disabled={zoom <= ZOOM_STEPS[0]}
                aria-label={texts.zoomOut}
                className="p-1 rounded-md text-gray-600 hover:text-gray-900 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <ZoomOut size={14} />
              </button>
              <button
                type="button"
                onClick={() => applyZoom(1)}
                disabled={zoom === 1}
                aria-label={texts.zoomReset}
                title={texts.zoomReset}
                className="px-1.5 py-0.5 text-xs font-mono text-gray-700 hover:text-indigo-700 disabled:hover:text-gray-700 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => stepZoom(1)}
                disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                aria-label={texts.zoomIn}
                className="p-1 rounded-md text-gray-600 hover:text-gray-900 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <ZoomIn size={14} />
              </button>
            </div>

            {canUndoMask && (
              <button
                type="button"
                onClick={onUndoStroke}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <Undo2 size={13} />
                {texts.undoErase}
              </button>
            )}

            {hasMasks && (
              <button
                type="button"
                onClick={onClearMasks}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-rose-700 hover:bg-rose-50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <Eraser size={13} />
                {texts.clearErases}
              </button>
            )}

            {hasOffsets && (
              <button
                type="button"
                onClick={onResetOffsets}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <RotateCcw size={13} />
                {texts.resetPositions}
              </button>
            )}

            {hasReordered && (
              <button
                type="button"
                onClick={onResetOrder}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <ArrowLeftRight size={13} />
                {texts.resetOrder}
              </button>
            )}
          </div>
        </div>

        {imageSize && geometry && (
          <dl className="text-xs text-gray-600 flex flex-wrap gap-x-4 gap-y-1">
            <div className="flex items-center gap-1.5">
              <dt>{texts.originalSize}:</dt>
              <dd className="font-mono text-gray-900">
                {imageSize.width}×{imageSize.height}
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt>{texts.sliceSize}:</dt>
              <dd className="font-mono text-indigo-700">
                {geometry.outputWidth}×{geometry.outputHeight}
              </dd>
            </div>
          </dl>
        )}
      </div>

      <div
        onWheel={handleWheel}
        className="relative bg-checkerboard p-6 sm:p-8 flex min-h-[320px] max-h-[70vh] overflow-auto custom-scrollbar"
      >
        <div
          className="relative shadow-xl ring-1 ring-black/5 shrink-0 m-auto"
          style={
            zoom > 1 && baseSize
              ? {
                  width: `${baseSize.width * zoom}px`,
                  height: `${baseSize.height * zoom}px`,
                }
              : undefined
          }
        >
          <img
            ref={imgRef}
            src={imageSrc}
            alt={imageName ?? ''}
            draggable={false}
            style={zoom >= 2 ? { imageRendering: 'pixelated' } : undefined}
            className={
              zoom > 1 && baseSize
                ? 'w-full h-full block select-none pointer-events-none'
                : 'max-w-full max-h-[55vh] object-contain block select-none pointer-events-none'
            }
          />
          <div
            ref={gridRef}
            onPointerLeave={() => setBrushCursor(null)}
            className="absolute inset-0 border border-indigo-500/60"
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(${gridCols}, 1fr)`,
              gridTemplateRows: `repeat(${gridRows}, 1fr)`,
            }}
          >
            {Array.from({ length: totalCells }).map((_, slotIndex) => {
              const sourceId = displayOrder[slotIndex] ?? slotIndex;
              const slotRow = Math.floor(slotIndex / gridCols);
              const slotCol = slotIndex % gridCols;
              const srcRow = Math.floor(sourceId / gridCols);
              const srcCol = sourceId % gridCols;
              const offset = getActiveOffset(sourceId);
              const isDraggingThis = liveDrag?.id === sourceId;
              const isShifted = offset.x !== 0 || offset.y !== 0;
              const isMovedSlot = sourceId !== slotIndex;
              const isReorderingThis =
                liveReorder !== null && liveReorder.overSlot === slotIndex;
              const cellStrokes = masks[sourceId] ?? [];
              const allStrokes =
                liveErase && liveErase.id === sourceId
                  ? [...cellStrokes, liveErase.stroke]
                  : cellStrokes;
              const hasCellMask = allStrokes.length > 0;
              const needsCellCover = isShifted || hasCellMask || isMovedSlot;
              const hasSelection = selectedFrames.length > 0;
              const isSelected = selectedSet.has(sourceId);

              const trimXPct =
                geometry && geometry.cellWidth > 0
                  ? (trimX / geometry.cellWidth) * 100
                  : 0;
              const trimYPct =
                geometry && geometry.cellHeight > 0
                  ? (trimY / geometry.cellHeight) * 100
                  : 0;

              return (
                <div
                  key={slotIndex}
                  tabIndex={0}
                  role="application"
                  aria-label={`slice_${slotRow}_${slotCol} (${formatSigned(offset.x)}, ${formatSigned(offset.y)})`}
                  onPointerDown={(e) =>
                    handlePointerDown(e, slotIndex, sourceId)
                  }
                  onPointerMove={handlePointerMove}
                  onPointerUp={finishDrag}
                  onPointerCancel={finishDrag}
                  onDoubleClick={(e) => {
                    if (tool === 'move' && isShifted) {
                      onChangeOffset(sourceId, { x: 0, y: 0 });
                    } else if (tool === 'select') {
                      onSelectRow(slotRow, e.shiftKey);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (tool === 'move') {
                      handleKeyDown(e, sourceId);
                    } else if (
                      tool === 'select' &&
                      (e.key === ' ' || e.key === 'Enter')
                    ) {
                      e.preventDefault();
                      onToggleSelectFrame(sourceId, e.shiftKey);
                    } else if (tool === 'reorder') {
                      let targetSlot: number | null = null;
                      if (e.key === 'ArrowLeft' && slotIndex > 0) {
                        targetSlot = slotIndex - 1;
                      } else if (
                        e.key === 'ArrowRight' &&
                        slotIndex < totalCells - 1
                      ) {
                        targetSlot = slotIndex + 1;
                      } else if (
                        e.key === 'ArrowUp' &&
                        slotIndex >= gridCols
                      ) {
                        targetSlot = slotIndex - gridCols;
                      } else if (
                        e.key === 'ArrowDown' &&
                        slotIndex + gridCols < totalCells
                      ) {
                        targetSlot = slotIndex + gridCols;
                      }
                      if (targetSlot !== null) {
                        e.preventDefault();
                        onReorderFrame(slotIndex, targetSlot);
                      }
                    }
                  }}
                  className={`group border-r border-b border-indigo-400/70 relative overflow-hidden touch-none select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-500 ${
                    tool === 'erase'
                      ? 'cursor-none'
                      : tool === 'select'
                        ? 'cursor-pointer'
                        : isDraggingThis || isReorderingThis
                          ? 'cursor-grabbing z-20'
                          : 'cursor-grab'
                  } ${
                    needsCellCover
                      ? format === 'jpg'
                        ? 'bg-white'
                        : 'bg-checkerboard'
                      : ''
                  }`}
                >
                  {/* Edited cell preview: uses a live canvas when eraser
                      strokes are present, or a lightweight CSS-translated
                      image when shifted or moved to a different slot. */}
                  {hasCellMask && canRenderShifted && geometry ? (
                    <div
                      className="absolute overflow-hidden pointer-events-none"
                      style={{
                        top: `${trimYPct}%`,
                        bottom: `${trimYPct}%`,
                        left: `${trimXPct}%`,
                        right: `${trimXPct}%`,
                      }}
                    >
                      <ErasedCellCanvas
                        img={imgRef.current}
                        row={srcRow}
                        col={srcCol}
                        geometry={geometry}
                        trimX={trimX}
                        trimY={trimY}
                        offset={offset}
                        strokes={allStrokes}
                        format={format}
                        pixelated={zoom >= 2}
                      />
                    </div>
                  ) : (
                    (isShifted || isMovedSlot) &&
                    canRenderShifted &&
                    imageSize &&
                    geometry && (
                      <div
                        className="absolute overflow-hidden pointer-events-none"
                        style={{
                          top: `${trimYPct}%`,
                          bottom: `${trimYPct}%`,
                          left: `${trimXPct}%`,
                          right: `${trimXPct}%`,
                        }}
                      >
                        <img
                          src={imageSrc}
                          alt=""
                          draggable={false}
                          className="absolute max-w-none select-none pointer-events-none"
                          style={{
                            width: `${(imageSize.width / geometry.outputWidth) * 100}%`,
                            height: `${(imageSize.height / geometry.outputHeight) * 100}%`,
                            left: `${-((srcCol * geometry.cellWidth + trimX) / geometry.outputWidth) * 100}%`,
                            top: `${-((srcRow * geometry.cellHeight + trimY) / geometry.outputHeight) * 100}%`,
                            transform: `translate(${(offset.x / imageSize.width) * 100}%, ${(offset.y / imageSize.height) * 100}%)`,
                            imageRendering: zoom >= 2 ? 'pixelated' : undefined,
                          }}
                        />
                      </div>
                    )
                  )}

                  {/* Center crosshairs for exact alignment; turn solid emerald
                      when the sprite's visual center magnetically snaps onto an
                      axis. */}
                  {showGuides && (
                    <>
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute inset-y-0 left-1/2 -translate-x-px transition-colors ${
                          isDraggingThis && liveDrag?.snappedX
                            ? 'border-l-2 border-emerald-500'
                            : isDraggingThis
                              ? 'border-l border-dashed border-amber-500'
                              : 'border-l border-dashed border-indigo-500/45 group-hover:border-amber-500/85 group-focus-visible:border-amber-500'
                        }`}
                      />
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute inset-x-0 top-1/2 -translate-y-px transition-colors ${
                          isDraggingThis && liveDrag?.snappedY
                            ? 'border-t-2 border-emerald-500'
                            : isDraggingThis
                              ? 'border-t border-dashed border-amber-500'
                              : 'border-t border-dashed border-indigo-500/45 group-hover:border-amber-500/85 group-focus-visible:border-amber-500'
                        }`}
                      />
                      {isDraggingThis &&
                        liveDrag?.snappedX &&
                        liveDrag?.snappedY && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white"
                          />
                        )}
                    </>
                  )}

                  {/* Trim guide */}
                  {(trimX > 0 || trimY > 0) &&
                    geometry &&
                    geometry.cellWidth > 0 &&
                    geometry.cellHeight > 0 && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute border border-red-500/70 border-dashed bg-red-500/10"
                        style={{
                          top: `${trimYPct}%`,
                          bottom: `${trimYPct}%`,
                          left: `${trimXPct}%`,
                          right: `${trimXPct}%`,
                        }}
                      />
                    )}

                  {/* Live offset readout */}
                  {(isShifted || isDraggingThis) && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1 left-1 px-1.5 py-0.5 rounded bg-gray-900/75 text-white font-mono text-[10px] leading-none"
                    >
                      {formatSigned(offset.x)},{formatSigned(offset.y)}
                    </span>
                  )}

                  {/* Selection highlight / dim overlay */}
                  {hasSelection && !isSelected && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 bg-gray-900/25 transition-colors"
                    />
                  )}
                  {isSelected && (
                    <>
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 ring-2 ring-inset ring-indigo-500 bg-indigo-500/10"
                      />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1 right-1 w-4 h-4 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-sm"
                      >
                        <Check size={10} strokeWidth={3} />
                      </span>
                    </>
                  )}

                  {/* Active move reference frame highlight */}
                  {tool === 'move' && sourceId === referenceId && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 ring-2 ring-inset ring-emerald-500/85"
                    />
                  )}

                  {/* Reorder / reference slot number badge & active drag highlight */}
                  {(tool === 'reorder' ||
                    hasReordered ||
                    (tool === 'move' && sourceId === referenceId)) && (
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute bottom-1 left-1 px-1 py-0.5 rounded font-mono text-[10px] leading-none ${
                        isReorderingThis
                          ? 'bg-amber-500 text-white font-semibold'
                          : tool === 'move' && sourceId === referenceId
                            ? 'bg-emerald-600 text-white font-semibold'
                            : isMovedSlot
                              ? 'bg-indigo-600/85 text-white'
                              : 'bg-gray-900/65 text-white'
                      }`}
                    >
                      {slotIndex + 1}
                    </span>
                  )}
                  {isReorderingThis && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 ring-2 ring-inset ring-amber-500 bg-amber-500/15"
                    />
                  )}
                </div>
              );
            })}
          </div>

          {/* High-contrast circular eraser cursor floating above the full grid
              so it never clips at cell borders and stays visible on light and
              dark sprites alike. */}
          {tool === 'erase' && brushCursor && (
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute rounded-full border-2 border-rose-600 shadow-[0_0_0_1.5px_rgba(255,255,255,0.95)] -translate-x-1/2 -translate-y-1/2 z-30 flex items-center justify-center ${
                liveErase ? 'bg-rose-500/35' : 'bg-rose-500/20'
              }`}
              style={{
                left: `${brushCursor.x}px`,
                top: `${brushCursor.y}px`,
                width: `${brushCursor.diameterPx}px`,
                height: `${brushCursor.diameterPx}px`,
              }}
            >
              {brushCursor.diameterPx >= 14 && (
                <span className="w-1 h-1 rounded-full bg-rose-600 ring-1 ring-white" />
              )}
            </span>
          )}
        </div>
      </div>

      <div className="px-4 py-3 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600">
        {imageName && <p className="truncate">{imageName}</p>}
        <p className="text-gray-500">
          {tool === 'erase'
            ? texts.eraseHint
            : tool === 'select'
              ? texts.selectHint
              : tool === 'reorder'
                ? texts.reorderHint
                : texts.dragToCenter}
        </p>
      </div>
    </section>
  );
};

export default SlicePreview;
