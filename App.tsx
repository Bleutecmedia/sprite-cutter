import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  RefreshCw,
  Layers,
  Settings2,
  Image as ImageIcon,
  Scissors,
  HelpCircle,
  Github,
  RotateCcw,
  Upload,
  AlertTriangle,
  Film,
  X,
} from 'lucide-react';
import {
  CellMasks,
  CellOffset,
  CellOffsets,
  EraserStroke,
  Language,
  SlicedImage,
  SliceConfig,
  GifConfig,
  Translations,
} from './types';
import {
  sliceImage,
  downloadAsZip,
  downloadSpriteSheet,
  releaseSlices,
  getSliceGeometry,
  detectSpriteGrid,
} from './utils/imageProcessing';
import { encodeGif, downloadGif, MAX_FPS } from './utils/gifExport';
import { useMediaQuery } from './hooks/useMediaQuery';
import { localePath, LANGUAGES, TEXTS } from './i18n';
import Button from './components/Button';
import ImageUploader from './components/ImageUploader';
import PresetInput from './components/PresetInput';
import HelpModal from './components/HelpModal';
import LandingSections from './components/LandingSections';
import GifPreview from './components/GifPreview';
import TrimControl from './components/TrimControl';
import BottomSheet from './components/BottomSheet';
import LanguagePicker from './components/LanguagePicker';
import SlicePreview from './components/SlicePreview';

const MAX_GRID = 50;

const DEFAULT_CONFIG: SliceConfig = {
  rows: 2,
  cols: 2,
  format: 'png',
  trimX: 0,
  trimY: 0,
};

const DEFAULT_GIF_CONFIG: GifConfig = {
  fps: 10,
  loop: true,
};

interface AppProps {
  lang: Language;
  texts: Translations;
  isDesktopApp?: boolean;
  onSelectLanguage?: (code: Language) => void;
}

const App: React.FC<AppProps> = ({
  lang,
  texts,
  isDesktopApp = false,
  onSelectLanguage,
}) => {
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [imageSize, setImageSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [config, setConfig] = useState<SliceConfig>(DEFAULT_CONFIG);
  const [cellOffsets, setCellOffsets] = useState<CellOffsets>({});
  const [cellMasks, setCellMasks] = useState<CellMasks>({});
  const [maskHistory, setMaskHistory] = useState<number[]>([]);
  const [frameOrder, setFrameOrder] = useState<number[]>([]);
  const [selectedFrames, setSelectedFrames] = useState<number[]>([]);
  const [slicedImages, setSlicedImages] = useState<SlicedImage[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  // The sheet is a small-screen affordance. Hiding it with CSS alone would
  // leave it mounted on desktop, where it locks page scrolling for a panel
  // nobody can see — so gate it on the same breakpoint Tailwind's lg uses.
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const isSheetOpen = showSettings && !isDesktop;

  const [gifConfig, setGifConfig] = useState<GifConfig>(DEFAULT_GIF_CONFIG);
  const [gifUrl, setGifUrl] = useState<string | null>(null);
  const [gifBlob, setGifBlob] = useState<Blob | null>(null);
  const [isEncoding, setIsEncoding] = useState(false);
  const [gifProgress, setGifProgress] = useState(0);
  // Only the landing view is prerendered, so reading the media query during
  // the editor's first render is safe.
  const [isPlaying, setIsPlaying] = useState(
    () =>
      typeof window === 'undefined' ||
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  const replaceInputRef = useRef<HTMLInputElement>(null);
  // Slices currently on screen, so we can revoke their blob URLs when a new
  // batch replaces them. Kept in a ref to stay out of the effect's deps.
  const activeSlices = useRef<SlicedImage[]>([]);
  const activeGifUrl = useRef<string | null>(null);
  const gifAbortRef = useRef<AbortController | null>(null);
  const lastSelectedIdRef = useRef<number | null>(null);

  const publishSlices = useCallback((next: SlicedImage[]) => {
    releaseSlices(activeSlices.current);
    activeSlices.current = next;
    setSlicedImages(next);
  }, []);

  /** Same revoke-then-replace discipline as publishSlices, for the GIF. */
  const publishGif = useCallback((blob: Blob | null) => {
    if (activeGifUrl.current) URL.revokeObjectURL(activeGifUrl.current);
    activeGifUrl.current = blob ? URL.createObjectURL(blob) : null;
    setGifBlob(blob);
    setGifUrl(activeGifUrl.current);
  }, []);

  // Re-slice whenever the image, grid or per-cell offsets change, debounced so
  // typing in the number inputs does not kick off a run per keystroke.
  useEffect(() => {
    if (!imageSrc) return;

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setIsProcessing(true);
      setError(null);
      try {
        const slices = await sliceImage(
          imageSrc,
          config.rows,
          config.cols,
          config.format,
          config.trimX,
          config.trimY,
          controller.signal,
          cellOffsets,
          cellMasks,
          frameOrder,
        );
        if (controller.signal.aborted) return;
        publishSlices(slices);
      } catch {
        if (!controller.signal.aborted) {
          setError(texts.errorSlice);
        }
      } finally {
        if (!controller.signal.aborted) setIsProcessing(false);
      }
    }, 250);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [
    imageSrc,
    config,
    cellOffsets,
    cellMasks,
    frameOrder,
    publishSlices,
    texts.errorSlice,
  ]);

  // Any change to the artwork, per-cell alignment, eraser strokes, order,
  // selection or timing makes an already-encoded GIF stale, so drop it rather
  // than show something that no longer matches the settings on screen.
  useEffect(() => {
    gifAbortRef.current?.abort();
    publishGif(null);
    setGifProgress(0);
  }, [
    imageSrc,
    config,
    cellOffsets,
    cellMasks,
    frameOrder,
    selectedFrames,
    gifConfig,
    publishGif,
  ]);

  // Changing the grid dimensions invalidates cell indices and sizes, so clear
  // per-cell manual offsets, eraser masks, frame order and selection.
  useEffect(() => {
    setCellOffsets({});
    setCellMasks({});
    setMaskHistory([]);
    setFrameOrder([]);
    setSelectedFrames([]);
    lastSelectedIdRef.current = null;
  }, [config.rows, config.cols]);

  // Release every outstanding blob URL when the app unmounts.
  useEffect(
    () => () => {
      releaseSlices(activeSlices.current);
      activeSlices.current = [];
      if (activeGifUrl.current) URL.revokeObjectURL(activeGifUrl.current);
      activeGifUrl.current = null;
    },
    [],
  );

  /**
   * Loads a new file. The grid configuration is deliberately preserved —
   * swapping in another sheet of the same layout is the common case.
   */
  const handleImageSelect = (file: File) => {
    setError(null);
    setImageFile(file);

    const reader = new FileReader();
    reader.onload = (e) => {
      const src = e.target?.result as string;
      const img = new Image();
      img.onload = () => {
        const detected = detectSpriteGrid(img, MAX_GRID);
        if (detected) {
          setConfig((prev) => ({
            ...prev,
            rows: detected.rows,
            cols: detected.cols,
          }));
        }
        setCellOffsets({});
        setCellMasks({});
        setMaskHistory([]);
        setFrameOrder([]);
        setSelectedFrames([]);
        lastSelectedIdRef.current = null;
        setImageSize({ width: img.width, height: img.height });
        setImageSrc(src);
      };
      img.onerror = () => setError(texts.noImage);
      img.src = src;
    };
    reader.onerror = () => setError(texts.noImage);
    reader.readAsDataURL(file);
  };

  /** Clears everything and returns to the landing view. */
  const handleStartOver = () => {
    publishSlices([]);
    publishGif(null);
    setImageFile(null);
    setImageSrc(null);
    setImageSize(null);
    setConfig(DEFAULT_CONFIG);
    setCellOffsets({});
    setCellMasks({});
    setMaskHistory([]);
    setFrameOrder([]);
    setSelectedFrames([]);
    lastSelectedIdRef.current = null;
    setGifConfig(DEFAULT_GIF_CONFIG);
    setError(null);
  };

  /** Resets grid, per-cell edits and animation settings to their defaults. */
  const handleResetSettings = () => {
    setConfig(DEFAULT_CONFIG);
    setCellOffsets({});
    setCellMasks({});
    setMaskHistory([]);
    setFrameOrder([]);
    setSelectedFrames([]);
    lastSelectedIdRef.current = null;
    setGifConfig(DEFAULT_GIF_CONFIG);
  };

  const handleChangeOffset = useCallback((id: number, offset: CellOffset) => {
    setCellOffsets((current) => {
      if (offset.x === 0 && offset.y === 0) {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      }
      return { ...current, [id]: offset };
    });
  }, []);

  const handleChangeOffsets = useCallback((updates: CellOffsets) => {
    setCellOffsets((current) => {
      const next = { ...current };
      for (const [key, offset] of Object.entries(updates)) {
        const id = Number(key);
        if (offset.x === 0 && offset.y === 0) {
          delete next[id];
        } else {
          next[id] = offset;
        }
      }
      return next;
    });
  }, []);

  const handleAddStroke = useCallback((id: number, stroke: EraserStroke) => {
    setCellMasks((current) => ({
      ...current,
      [id]: [...(current[id] ?? []), stroke],
    }));
    setMaskHistory((history) => [...history, id]);
  }, []);

  const handleUndoStroke = useCallback(() => {
    if (maskHistory.length === 0) return;
    const lastId = maskHistory[maskHistory.length - 1];
    setMaskHistory((history) => history.slice(0, -1));
    setCellMasks((current) => {
      const list = current[lastId];
      if (!list || list.length === 0) return current;
      const next = { ...current };
      if (list.length === 1) {
        delete next[lastId];
      } else {
        next[lastId] = list.slice(0, -1);
      }
      return next;
    });
  }, [maskHistory]);

  const handleClearMasks = useCallback(() => {
    setCellMasks({});
    setMaskHistory([]);
  }, []);

  const totalCells = config.rows * config.cols;
  const effectiveOrder = useMemo(
    () =>
      frameOrder.length === totalCells
        ? frameOrder
        : Array.from({ length: totalCells }, (_, i) => i),
    [frameOrder, totalCells],
  );
  const hasReordered = useMemo(
    () => effectiveOrder.some((srcId, slot) => srcId !== slot),
    [effectiveOrder],
  );

  const handleReorderFrame = useCallback(
    (fromSlot: number, toSlot: number) => {
      if (fromSlot === toSlot) return;
      setFrameOrder((current) => {
        const base =
          current.length === totalCells
            ? [...current]
            : Array.from({ length: totalCells }, (_, i) => i);
        if (
          fromSlot < 0 ||
          fromSlot >= base.length ||
          toSlot < 0 ||
          toSlot >= base.length
        ) {
          return current;
        }
        const [moved] = base.splice(fromSlot, 1);
        base.splice(toSlot, 0, moved);
        return base.some((srcId, slot) => srcId !== slot) ? base : [];
      });
    },
    [totalCells],
  );

  const handleResetOrder = useCallback(() => {
    setFrameOrder([]);
  }, []);

  const handleToggleSelectFrame = useCallback(
    (id: number, shiftKey: boolean) => {
      const anchor = lastSelectedIdRef.current;
      lastSelectedIdRef.current = id;
      setSelectedFrames((current) => {
        const next = new Set(current);
        if (shiftKey && anchor !== null) {
          const slotA = effectiveOrder.indexOf(anchor);
          const slotB = effectiveOrder.indexOf(id);
          if (slotA !== -1 && slotB !== -1) {
            const start = Math.min(slotA, slotB);
            const end = Math.max(slotA, slotB);
            for (let s = start; s <= end; s++) {
              next.add(effectiveOrder[s]);
            }
          } else {
            next.add(id);
          }
        } else if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return Array.from(next).sort((a, b) => a - b);
      });
    },
    [effectiveOrder],
  );

  const handleSetFrameSelected = useCallback(
    (id: number, selected: boolean) => {
      lastSelectedIdRef.current = id;
      setSelectedFrames((current) => {
        const has = current.includes(id);
        if (selected === has) return current;
        if (selected) {
          return [...current, id].sort((a, b) => a - b);
        }
        return current.filter((item) => item !== id);
      });
    },
    [],
  );

  const handleSelectRow = useCallback(
    (row: number, additive: boolean) => {
      const rowStart = row * config.cols;
      const rowIds = effectiveOrder.slice(rowStart, rowStart + config.cols);
      lastSelectedIdRef.current = rowIds[rowIds.length - 1] ?? null;
      setSelectedFrames((current) => {
        if (!additive) return [...rowIds].sort((a, b) => a - b);
        const next = new Set(current);
        for (const id of rowIds) next.add(id);
        return Array.from(next).sort((a, b) => a - b);
      });
    },
    [config.cols, effectiveOrder],
  );

  const handleSelectAllFrames = useCallback(() => {
    const total = config.rows * config.cols;
    setSelectedFrames(Array.from({ length: total }, (_, i) => i));
    lastSelectedIdRef.current = total > 0 ? total - 1 : null;
  }, [config.rows, config.cols]);

  const handleClearSelection = useCallback(() => {
    setSelectedFrames([]);
    lastSelectedIdRef.current = null;
  }, []);

  const handleDownload = async () => {
    if (slicedImages.length === 0) return;
    setError(null);
    const base = imageFile?.name.replace(/\.[^.]+$/, '') ?? 'sprites';
    try {
      await downloadAsZip(slicedImages, `${base}_slices.zip`);
    } catch {
      setError(texts.errorZip);
    }
  };

  const handleDownloadSpriteSheet = async () => {
    if (!imageSrc || slicedImages.length === 0) return;
    setError(null);
    const base = imageFile?.name.replace(/\.[^.]+$/, '') ?? 'sprites';
    const ext = config.format === 'png' ? 'png' : 'jpg';
    try {
      await downloadSpriteSheet(
        imageSrc,
        config.rows,
        config.cols,
        config.format,
        config.trimX,
        config.trimY,
        cellOffsets,
        cellMasks,
        `${base}_spritesheet.${ext}`,
        frameOrder,
      );
    } catch {
      setError(texts.errorSlice);
    }
  };

  const handleGenerateGif = async () => {
    const activeCount =
      selectedFrames.length > 0 ? selectedFrames.length : slicedImages.length;
    if (!imageSrc || activeCount < 2) return;

    gifAbortRef.current?.abort();
    const controller = new AbortController();
    gifAbortRef.current = controller;

    setIsEncoding(true);
    setGifProgress(0);
    setError(null);

    try {
      const gifFrameIndices =
        selectedFrames.length > 0
          ? effectiveOrder.filter((id) => selectedSet.has(id))
          : hasReordered
            ? effectiveOrder
            : undefined;
      const blob = await encodeGif({
        imageSrc,
        rows: config.rows,
        cols: config.cols,
        trimX: config.trimX,
        trimY: config.trimY,
        offsets: cellOffsets,
        masks: cellMasks,
        frameIndices: gifFrameIndices,
        fps: gifConfig.fps,
        loop: gifConfig.loop,
        signal: controller.signal,
        onProgress: (done, total) =>
          setGifProgress(Math.round((done / total) * 100)),
      });
      if (controller.signal.aborted) return;
      publishGif(blob);
    } catch (e) {
      // An abort means the settings changed underneath us; the invalidation
      // effect has already cleared the result.
      if (e instanceof DOMException && e.name === 'AbortError') return;
      setError(texts.errorGif);
    } finally {
      if (gifAbortRef.current === controller) {
        gifAbortRef.current = null;
        setIsEncoding(false);
      }
    }
  };

  const handleDownloadGif = () => {
    if (!gifBlob) return;
    const base = imageFile?.name.replace(/\.[^.]+$/, '') ?? 'sprites';
    downloadGif(gifBlob, `${base}_animation.gif`);
  };

  const handleReplaceFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.[0]) handleImageSelect(e.target.files[0]);
    e.target.value = '';
  };

  // Dismiss the drop-to-replace overlay on Escape, drag cancellation, or focus loss.
  useEffect(() => {
    if (!isDraggingOver) return;
    const dismiss = () => setIsDraggingOver(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', dismiss);
    window.addEventListener('dragend', dismiss);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('dragend', dismiss);
    };
  }, [isDraggingOver]);

  // Whole-page drop target while an image is loaded, so dragging a new file
  // anywhere over the editor swaps it instead of doing nothing.
  const handleWindowDragOver = (e: React.DragEvent) => {
    if (!imageSrc) return;
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    setIsDraggingOver(true);
  };

  const handleWindowDragLeave = (e: React.DragEvent) => {
    const related = e.relatedTarget as Node | null;
    if (!related || !e.currentTarget.contains(related)) {
      setIsDraggingOver(false);
    }
  };

  const handleWindowDrop = (e: React.DragEvent) => {
    if (!imageSrc) return;
    e.preventDefault();
    setIsDraggingOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file?.type.startsWith('image/')) handleImageSelect(file);
  };

  const geometry = imageSize
    ? getSliceGeometry(
        imageSize.width,
        imageSize.height,
        config.rows,
        config.cols,
        config.trimX,
        config.trimY,
      )
    : null;

  const averageKb =
    slicedImages.length > 0
      ? Math.round(
          slicedImages.reduce((sum, img) => sum + img.blob.size, 0) /
            slicedImages.length /
            1024,
        )
      : 0;

  const selectedSet = useMemo(() => new Set(selectedFrames), [selectedFrames]);
  const { previewFrames, previewFrameNumbers } = useMemo(() => {
    const frames: SlicedImage[] = [];
    const numbers: number[] = [];
    slicedImages.forEach((img, slotIndex) => {
      if (selectedFrames.length === 0 || selectedSet.has(img.id)) {
        frames.push(img);
        numbers.push(slotIndex + 1);
      }
    });
    return { previewFrames: frames, previewFrameNumbers: numbers };
  }, [slicedImages, selectedFrames.length, selectedSet]);

  // A single cell is a still image; there is nothing to animate.
  const canAnimate = slicedImages.length > 1;
  const canExportGif = previewFrames.length > 1;
  const hasPreviewEdits =
    Object.keys(cellOffsets).length > 0 ||
    Object.keys(cellMasks).length > 0 ||
    hasReordered;
  const gifKb = gifBlob ? Math.round(gifBlob.size / 1024) : 0;

  // Trim is taken off both sides, so half the cell minus a pixel is as far as
  // it can go before there is nothing left to export.
  const maxTrimX = geometry
    ? Math.max(0, Math.floor((geometry.cellWidth - 1) / 2))
    : 0;
  const maxTrimY = geometry
    ? Math.max(0, Math.floor((geometry.cellHeight - 1) / 2))
    : 0;

  // Denser grids mean smaller cells, which can leave a previously fine trim
  // value larger than the cell can take — sliceImage would just return
  // nothing. Pull it back into range instead.
  useEffect(() => {
    if (!imageSize) return;
    setConfig((current) => {
      const trimX = Math.min(current.trimX, maxTrimX);
      const trimY = Math.min(current.trimY, maxTrimY);
      if (trimX === current.trimX && trimY === current.trimY) return current;
      return { ...current, trimX, trimY };
    });
  }, [imageSize, maxTrimX, maxTrimY]);

  // Shared by the desktop sidebar and the mobile bottom sheet, so the two
  // cannot drift apart.
  const settingsBody = (
    <>
      <div className="grid grid-cols-2 gap-5">
        <PresetInput
          label={texts.cols}
          value={config.cols}
          onChange={(val) => setConfig({ ...config, cols: val })}
          presets={[2, 3, 4, 6]}
          min={1}
          max={MAX_GRID}
        />
        <PresetInput
          label={texts.rows}
          value={config.rows}
          onChange={(val) => setConfig({ ...config, rows: val })}
          presets={[2, 3, 4, 5]}
          min={1}
          max={MAX_GRID}
        />
      </div>

      <div className="bg-gray-50 p-5 rounded-xl border border-gray-200">
        <h3 className="text-sm font-semibold text-gray-900 mb-4 flex items-center gap-2">
          <Scissors size={16} className="text-indigo-600" />
          {texts.trimSettings}
        </h3>
        <div className="space-y-5">
          <TrimControl
            id="config-trimX"
            label={texts.trimX}
            value={config.trimX}
            max={maxTrimX}
            onChange={(val) => setConfig({ ...config, trimX: val })}
          />
          <TrimControl
            id="config-trimY"
            label={texts.trimY}
            value={config.trimY}
            max={maxTrimY}
            onChange={(val) => setConfig({ ...config, trimY: val })}
          />
        </div>
      </div>

      <div>
        <span
          className="block text-sm font-medium text-gray-700 mb-3"
          id="format-label"
        >
          {texts.format}
        </span>
        <div
          role="group"
          aria-labelledby="format-label"
          className="grid grid-cols-2 gap-2 p-1 bg-gray-100 rounded-xl"
        >
          {(['png', 'jpg'] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              onClick={() => setConfig({ ...config, format: fmt })}
              aria-pressed={config.format === fmt}
              className={`px-4 py-2 rounded-lg text-sm font-bold transition-colors ${
                config.format === fmt
                  ? 'bg-white text-indigo-700 shadow-sm'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              {fmt.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-gray-50 p-5 rounded-xl border border-gray-200">
        <h3 className="text-sm font-semibold text-gray-900 mb-4 flex items-center gap-2">
          <Film size={16} className="text-indigo-600" />
          {texts.gifSection}
        </h3>

        <div className="space-y-4">
          <PresetInput
            label={texts.fps}
            value={gifConfig.fps}
            onChange={(val) => setGifConfig({ ...gifConfig, fps: val })}
            presets={[5, 10, 12, 20]}
            min={1}
            max={MAX_FPS}
          />

          <div>
            <span
              className="block text-sm font-medium text-gray-700 mb-3"
              id="gif-loop-label"
            >
              {texts.gifLoop}
            </span>
            <div
              role="group"
              aria-labelledby="gif-loop-label"
              className="grid grid-cols-2 gap-2 p-1 bg-gray-100 rounded-xl"
            >
              {(
                [
                  [true, texts.gifLoopForever],
                  [false, texts.gifLoopOnce],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setGifConfig({ ...gifConfig, loop: value })}
                  aria-pressed={gifConfig.loop === value}
                  className={`px-3 py-2 rounded-lg text-sm font-bold transition-colors ${
                    gifConfig.loop === value
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <Button
            onClick={handleGenerateGif}
            variant="secondary"
            fullWidth
            disabled={!canExportGif || isProcessing || isEncoding}
            icon={<Film size={18} />}
          >
            {isEncoding
              ? `${texts.encodingGif} ${gifProgress}%`
              : texts.generateGif}
          </Button>

          {!canExportGif && (
            <p className="text-xs text-gray-500 text-center">
              {texts.gifNeedsFrames}
            </p>
          )}

          {gifBlob && !isEncoding && (
            <Button
              onClick={handleDownloadGif}
              fullWidth
              icon={<Download size={18} />}
            >
              {texts.downloadGif} · {gifKb} KB
            </Button>
          )}
        </div>
      </div>

      <div className="space-y-2.5">
        <Button
          onClick={handleDownloadSpriteSheet}
          variant="secondary"
          fullWidth
          disabled={!hasPreviewEdits || slicedImages.length === 0 || isProcessing}
          icon={<Download size={18} />}
        >
          {texts.downloadSpriteSheet}
        </Button>

        <Button
          onClick={handleDownload}
          fullWidth
          disabled={slicedImages.length === 0 || isProcessing}
          icon={<Download size={20} />}
          className="h-12 text-base"
        >
          {texts.downloadAll}
        </Button>
      </div>
    </>
  );

  return (
    <div
      className="min-h-screen flex flex-col bg-gray-50 font-sans"
      onDragOver={handleWindowDragOver}
      onDragLeave={handleWindowDragLeave}
      onDrop={handleWindowDrop}
    >
      <HelpModal
        isOpen={showHelp}
        onClose={() => setShowHelp(false)}
        texts={texts}
      />

      <BottomSheet
        isOpen={isSheetOpen}
        onClose={() => setShowSettings(false)}
        title={texts.settings}
        closeLabel={texts.close}
      >
        <div className="flex justify-end mb-4">
          <button
            type="button"
            onClick={handleResetSettings}
            className="text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 px-2.5 py-1.5 rounded-md transition-colors"
          >
            {texts.reset}
          </button>
        </div>
        <div className="space-y-7">{settingsBody}</div>
      </BottomSheet>

      {/* Drop-to-replace affordance */}
      {isDraggingOver && (
        <div className="fixed inset-0 z-40 bg-indigo-600/15 backdrop-blur-sm flex items-center justify-center pointer-events-none">
          <div className="bg-white rounded-2xl shadow-xl px-8 py-6 flex items-center gap-3 border-2 border-dashed border-indigo-500">
            <Upload className="text-indigo-600" />
            <span className="font-semibold text-gray-900">
              {texts.dropToReplace}
            </span>
          </div>
        </div>
      )}

      <header className="bg-white/90 border-b border-gray-200 sticky top-0 z-30 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          {isDesktopApp ? (
            <button
              type="button"
              onClick={handleStartOver}
              className="flex items-center gap-2 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <span className="bg-gradient-to-br from-indigo-500 to-indigo-700 p-2 rounded-lg">
                <Layers className="text-white w-5 h-5" />
              </span>
              <span className="text-xl font-bold text-gray-900">
                {texts.title}
              </span>
            </button>
          ) : (
            <a
              href={localePath(lang)}
              className="flex items-center gap-2 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <span className="bg-gradient-to-br from-indigo-500 to-indigo-700 p-2 rounded-lg">
                <Layers className="text-white w-5 h-5" />
              </span>
              <span className="text-xl font-bold text-gray-900">
                {texts.title}
              </span>
            </a>
          )}

          <div className="flex items-center gap-1 sm:gap-2">
            {imageSrc && (
              <>
                {/* Primary escape hatch: swap the image, keep the grid. */}
                <button
                  type="button"
                  onClick={() => replaceInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  <Upload size={16} />
                  <span className="hidden sm:inline">{texts.replaceImage}</span>
                </button>
                <button
                  type="button"
                  onClick={handleStartOver}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  <RotateCcw size={16} />
                  <span className="hidden sm:inline">{texts.startOver}</span>
                </button>
                <span className="w-px h-6 bg-gray-200 mx-1" aria-hidden="true" />
              </>
            )}

            <button
              type="button"
              onClick={() => setShowHelp(true)}
              className="p-2 text-gray-600 hover:text-indigo-700 hover:bg-indigo-50 rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              aria-label={texts.howToUse}
            >
              <HelpCircle size={22} />
            </button>

            <LanguagePicker
              lang={lang}
              texts={texts}
              onSelectLanguage={onSelectLanguage}
            />
          </div>
        </div>
      </header>

      <input
        ref={replaceInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        onChange={handleReplaceFile}
        tabIndex={-1}
      />

      <main className="flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8">
        {!imageSrc ? (
          <div className="pb-16">
            {/* Hero: headline, one line of context, then straight to the tool. */}
            <div className="pt-10 sm:pt-14 max-w-3xl mx-auto text-center">
              <h1 className="text-3xl sm:text-4xl lg:text-5xl font-extrabold text-gray-900 tracking-tight">
                {texts.heroTitle}
              </h1>
              <p className="mt-4 text-base sm:text-lg text-gray-600 leading-relaxed">
                {texts.heroSubtitle}
              </p>
            </div>

            <div className="mt-8 max-w-3xl mx-auto">
              <ImageUploader
                onImageSelected={handleImageSelect}
                texts={texts}
              />
              {error && (
                <p
                  role="alert"
                  className="mt-4 flex items-center justify-center gap-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3"
                >
                  <AlertTriangle size={16} className="shrink-0" />
                  {error}
                </p>
              )}
            </div>

            {!isDesktopApp && <LandingSections texts={texts} />}
          </div>
        ) : (
          <div className="py-6 sm:py-8">
            {error && (
              <p
                role="alert"
                className="mb-6 flex items-center gap-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3"
              >
                <AlertTriangle size={16} className="shrink-0" />
                {error}
              </p>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Desktop keeps the settings in a sticky sidebar. Below lg the
                  same controls live in the bottom sheet instead: they run
                  taller than a phone viewport and would bury the preview.
                  Mounting only one of the two avoids duplicate DOM IDs. */}
              {isDesktop && (
                <div className="lg:col-span-4 lg:order-2">
                  <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6 lg:sticky lg:top-24">
                    <div className="flex items-center justify-between mb-6 pb-4 border-b border-gray-100">
                      <h2 className="font-semibold text-gray-900 flex items-center gap-2">
                        <Settings2 size={20} className="text-gray-700" />
                        {texts.settings}
                      </h2>
                      <button
                        type="button"
                        onClick={handleResetSettings}
                        className="text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 px-2.5 py-1.5 rounded-md transition-colors"
                      >
                        {texts.reset}
                      </button>
                    </div>

                    <div className="space-y-7">{settingsBody}</div>
                  </div>
                </div>
              )}

              <div className="lg:col-span-8 lg:order-1 flex flex-col gap-6">
                <SlicePreview
                  imageSrc={imageSrc}
                  imageName={imageFile?.name}
                  imageSize={imageSize}
                  geometry={geometry}
                  rows={config.rows}
                  cols={config.cols}
                  maxGrid={MAX_GRID}
                  trimX={config.trimX}
                  trimY={config.trimY}
                  format={config.format}
                  offsets={cellOffsets}
                  masks={cellMasks}
                  frameOrder={frameOrder}
                  selectedFrames={selectedFrames}
                  canUndoMask={maskHistory.length > 0}
                  onChangeOffset={handleChangeOffset}
                  onChangeOffsets={handleChangeOffsets}
                  onResetOffsets={() => setCellOffsets({})}
                  onAddStroke={handleAddStroke}
                  onUndoStroke={handleUndoStroke}
                  onClearMasks={handleClearMasks}
                  onReorderFrame={handleReorderFrame}
                  onResetOrder={handleResetOrder}
                  onToggleSelectFrame={handleToggleSelectFrame}
                  onSetFrameSelected={handleSetFrameSelected}
                  onSelectRow={handleSelectRow}
                  onSelectAllFrames={handleSelectAllFrames}
                  onClearSelection={handleClearSelection}
                  texts={texts}
                />

                {canAnimate && (
                  <section className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                      <h2 className="font-semibold text-gray-900 flex items-center gap-2">
                        <Film size={18} className="text-indigo-600" />
                        {texts.gifPreview}
                        {selectedFrames.length > 0 && (
                          <span className="text-xs font-semibold text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded-full border border-indigo-100">
                            {previewFrames.length} / {slicedImages.length}{' '}
                            {texts.selectedCount}
                          </span>
                        )}
                      </h2>
                      {selectedFrames.length > 0 && (
                        <button
                          type="button"
                          onClick={handleClearSelection}
                          className="inline-flex items-center gap-1 text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 px-2 py-1 rounded-md transition-colors"
                        >
                          <X size={13} />
                          {texts.clearSelection}
                        </button>
                      )}
                    </div>

                    <div
                      className={`grid gap-6 ${gifUrl ? 'sm:grid-cols-2' : 'max-w-xs'}`}
                    >
                      <GifPreview
                        frames={previewFrames}
                        frameNumbers={previewFrameNumbers}
                        fps={gifConfig.fps}
                        isPlaying={isPlaying}
                        onTogglePlay={() => setIsPlaying((playing) => !playing)}
                        texts={texts}
                      />

                      {gifUrl && (
                        <div className="flex flex-col gap-3">
                          <div className="bg-checkerboard rounded-xl border border-gray-200 aspect-square max-h-[280px] relative overflow-hidden">
                            <img
                              src={gifUrl}
                              alt={texts.gifReady}
                              className="absolute inset-0 w-full h-full object-contain p-2"
                            />
                          </div>
                          <p className="text-xs text-gray-600">
                            {texts.gifReady} · {gifKb} KB
                          </p>
                        </div>
                      )}
                    </div>
                  </section>
                )}

                <section className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6">
                  <div className="flex flex-wrap items-center justify-between mb-3 gap-3">
                    <h2 className="font-semibold text-gray-900 flex items-center gap-2">
                      <ImageIcon size={18} className="text-indigo-600" />
                      {texts.generated}
                      <span className="text-xs font-semibold text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded-full border border-indigo-100">
                        {slicedImages.length}
                      </span>
                      {selectedFrames.length > 0 && (
                        <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                          {selectedFrames.length} {texts.selectedCount}
                        </span>
                      )}
                    </h2>
                    <div className="flex flex-wrap items-center gap-2">
                      {slicedImages.length > 1 &&
                        selectedFrames.length < slicedImages.length && (
                          <button
                            type="button"
                            onClick={handleSelectAllFrames}
                            className="text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 px-2 py-1 rounded-md transition-colors"
                          >
                            {texts.selectAll}
                          </button>
                        )}
                      {selectedFrames.length > 0 && (
                        <button
                          type="button"
                          onClick={handleClearSelection}
                          className="inline-flex items-center gap-1 text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-100 px-2 py-1 rounded-md transition-colors"
                        >
                          <X size={13} />
                          {texts.clearSelection}
                        </button>
                      )}
                      {slicedImages.length > 0 && (
                        <p className="text-xs text-gray-600">
                          {config.format.toUpperCase()} · {averageKb} KB{' '}
                          {texts.avgSize}
                        </p>
                      )}
                    </div>
                  </div>
                  {slicedImages.length > 1 && (
                    <p className="text-xs text-gray-500 mb-3">
                      {texts.selectHint}
                    </p>
                  )}

                  <div aria-live="polite" aria-busy={isProcessing}>
                    {isProcessing ? (
                      <div className="flex flex-col items-center justify-center py-14 bg-gray-50 rounded-xl border border-dashed border-gray-200">
                        <RefreshCw
                          className="animate-spin mb-3 text-indigo-600"
                          size={30}
                        />
                        <p className="font-medium text-gray-600">
                          {texts.processing}
                        </p>
                      </div>
                    ) : (
                      <ul
                        role="listbox"
                        aria-multiselectable="true"
                        aria-label={texts.generated}
                        className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-3 max-h-[300px] overflow-y-auto p-2 custom-scrollbar bg-gray-50 rounded-xl border border-gray-100"
                      >
                        {slicedImages.map((img, slotIndex) => {
                          const hasSelection = selectedFrames.length > 0;
                          const isSelected = selectedSet.has(img.id);
                          return (
                            <li
                              key={img.id}
                              onClick={(e) =>
                                handleToggleSelectFrame(img.id, e.shiftKey)
                              }
                              onKeyDown={(e) => {
                                if (e.key === ' ' || e.key === 'Enter') {
                                  e.preventDefault();
                                  handleToggleSelectFrame(img.id, e.shiftKey);
                                }
                              }}
                              tabIndex={0}
                              role="option"
                              aria-selected={isSelected}
                              className={`aspect-square bg-white rounded-lg overflow-hidden relative group cursor-pointer select-none transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                                isSelected
                                  ? 'border-2 border-indigo-500 ring-2 ring-indigo-500/25'
                                  : hasSelection
                                    ? 'border border-gray-200 opacity-45 hover:opacity-85'
                                    : 'border border-gray-200 hover:border-indigo-300'
                              }`}
                            >
                              <img
                                src={img.url}
                                alt={img.fileName}
                                draggable={false}
                                className="w-full h-full object-contain p-1 pointer-events-none"
                              />
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute top-1 left-1 px-1 py-0.5 rounded bg-gray-900/65 text-white font-mono text-[10px] leading-none"
                              >
                                {slotIndex + 1}
                              </span>
                              {isSelected && (
                                <span
                                  aria-hidden="true"
                                  className="pointer-events-none absolute top-1 right-1 w-4 h-4 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-sm"
                                >
                                  <Check size={10} strokeWidth={3} />
                                </span>
                              )}
                              <a
                                href={img.url}
                                download={img.fileName}
                                onClick={(e) => e.stopPropagation()}
                                aria-label={`${texts.downloadSlice}: ${img.fileName}`}
                                title={texts.downloadSlice}
                                className="absolute bottom-1 right-1 p-1.5 rounded-md bg-gray-900/75 text-white opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-indigo-600 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                              >
                                <Download size={12} />
                              </a>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </section>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Small-screen action bar: the settings live behind it, and the ZIP
          download stays reachable without scrolling to the end. */}
      {imageSrc && (
        <div className="lg:hidden sticky bottom-0 z-30 bg-white/95 backdrop-blur-md border-t border-gray-200 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] flex items-center gap-3">
          <Button
            onClick={() => setShowSettings(true)}
            variant="secondary"
            icon={<Settings2 size={18} />}
            className="flex-1 h-12 whitespace-nowrap"
          >
            {texts.settingsShort}
          </Button>
          <Button
            onClick={handleDownload}
            disabled={slicedImages.length === 0 || isProcessing}
            icon={<Download size={18} />}
            className="flex-1 h-12 whitespace-nowrap"
          >
            {texts.downloadAllShort}
          </Button>
        </div>
      )}

      <footer className="border-t border-gray-200 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 text-sm text-gray-600 flex flex-col gap-5">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
            <p>{texts.footerNote}</p>
            <a
              href="https://github.com/Bleutecmedia/sprite-cutter"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-gray-900 transition-colors"
            >
              <Github size={16} />
              GitHub
            </a>
          </div>

          <p className="text-xs text-gray-500 text-center sm:text-left">
            {texts.title} © 2026{' '}
            <a
              href="https://bleutecmedia.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-indigo-700 underline underline-offset-2 transition-colors"
            >
              Bleutecmedia
            </a>
            {' · '}
            {texts.basedOn}{' '}
            <a
              href="https://github.com/oslook/sprite-cutter"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-indigo-700 underline underline-offset-2 transition-colors"
            >
              oslook/sprite-cutter
            </a>
            {' · '}
            MIT
          </p>

          {/* Every locale linked in the footer on the web, so crawlers reach
              them all without having to open the header menu. */}
          {!isDesktopApp && (
            <nav
              aria-label={texts.switchLanguage}
              className="flex flex-wrap items-center justify-center sm:justify-start gap-x-5 gap-y-2 pt-4 border-t border-gray-100"
            >
              {LANGUAGES.map((code) => (
                <a
                  key={code}
                  href={localePath(code)}
                  hrefLang={TEXTS[code].htmlLang}
                  lang={TEXTS[code].htmlLang}
                  aria-current={code === lang ? 'page' : undefined}
                  className={
                    code === lang
                      ? 'font-semibold text-indigo-700'
                      : 'hover:text-indigo-700 transition-colors'
                  }
                >
                  {TEXTS[code].languageName}
                </a>
              ))}
            </nav>
          )}
        </div>
      </footer>
    </div>
  );
};

export default App;
