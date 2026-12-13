# SpriteCutter — Image Slicing Tool

Split sprite sheets, sticker packs, and grid images into individual files.
Everything runs in the browser via the Canvas API — no upload, no server, no
account.

Available in 6 locales: English (`/`), Simplified Chinese (`/zh/`), Traditional
Chinese (`/zh-Hant/`), Japanese (`/ja/`), Korean (`/ko/`), and Spanish (`/es/`).

## Features

- **Visual slicing** — grid overlay on the source image, updated live as you
  change rows and columns (up to 50×50).
- **Edge trimming** — crop a fixed number of pixels from every cell with sliders
  or exact numeric inputs to drop dividing lines or padding. A red dashed guide
  shows what will be kept.
- **Animation preview & GIF export** — play back the sliced frames at any frame
  rate (up to 50 fps) and export the sequence as a looping or one-shot animated
  GIF with 1-bit transparency.
- **Batch export** — download every slice as one ZIP, or grab an individual
  slice on hover.
- **Format control** — PNG (lossless, keeps transparency) or JPG (quality 0.9,
  transparent areas filled white).
- **Responsive editor** — sticky settings sidebar on desktop, slide-up bottom
  sheet and sticky action bar on small screens.
- **Local processing** — images never leave the device.
- **Six locales with their own URLs** — each is prerendered to static HTML with
  its own `lang`, title, description, canonical, FAQ JSON-LD and hreflang tags.

## Tech stack

- [React 19](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/)
- [Vite 6](https://vite.dev/) — client build plus an SSR pass used for prerendering
- [Tailwind CSS 3](https://tailwindcss.com/) — compiled at build time
- [Lucide React](https://lucide.dev/) for icons
- [`jszip`](https://stuk.github.io/jszip/) and
  [`file-saver`](https://github.com/eligrey/FileSaver.js/) for the ZIP export
- [`gifenc`](https://github.com/mattdesl/gifenc) for client-side animated GIF
  encoding

## Getting started

Requires Node.js 20 or newer (the build uses `node --env-file-if-exists`).

```bash
npm install
npm run dev
```

Open http://localhost:3000. The dev server serves English at `/` and each other
locale at `/<lang>/` (e.g. `/zh/`, `/es/`).

## Building

`SITE_URL` is required: it is the origin used to generate canonical, hreflang
and sitemap URLs. The build fails rather than emit tags pointing at the wrong
host.

```bash
cp .env.example .env      # then edit SITE_URL
npm run build
```

or inline:

```bash
SITE_URL=https://example.com npm run build
```

`npm run build` runs three steps:

1. `vite build` — client bundle into `dist/`, leaving `<!--app-html-->` and the
   `<!--seo-start-->` / `<!--seo-end-->` markers in `dist/index.html`.
2. `vite build --config vite.config.ssr.ts` — renders `entry-server.tsx` and the
   locale data into `dist-ssr/` (a build artifact, removed afterwards).
3. `node scripts/prerender.mjs` — renders the landing view for each locale,
   swaps in the per-locale head, and writes `dist/index.html`,
   `dist/<lang>/index.html` for every non-default locale, `sitemap.xml` and
   `robots.txt`.

Other scripts:

```bash
npm run typecheck    # tsc --noEmit
npm run preview      # serve dist/ locally
npm run build:client # client bundle only, no prerender
```

## Local deployment

To run the production build locally (prerendered static files in `dist/`):

```bash
npm ci
SITE_URL=http://localhost:4173 npm run build
npm run preview -- --host 0.0.0.0 --port 4173
```

Open http://localhost:4173 (or `/es/`, `/zh/`, `/zh-Hant/`, `/ja/`, `/ko/`).
If you prefer to store `SITE_URL` in `.env`, copy `.env.example` to `.env`,
set `SITE_URL=http://localhost:4173`, and run `npm run build` followed by
`npm run preview -- --host 0.0.0.0 --port 4173`.

For active development with hot reload instead of a static build:

```bash
npm run dev
```

This serves the app at http://localhost:3000.

## Desktop app (Electron)

SpriteCutter can be packaged as a standalone, zero-dependency desktop app for
Linux (`AppImage`) and Windows (portable `.exe`). Desktop builds use relative
asset paths (`ELECTRON_BUILD=1`), store the selected language in
`localStorage`, hide the web landing/SEO sections, and open external links in
the system browser.

Run locally in Electron:

```bash
npm install
npm run electron:start
```

Build standalone desktop releases into `release/`:

```bash
npm run dist:linux   # release/SpriteCutter-<version>-linux-x86_64.AppImage
npm run dist:win     # release/SpriteCutter-<version>-win-x64-portable.exe
npm run dist         # builds both Linux AppImage and Windows portable .exe
```

Notes:
- Building the Windows portable `.exe` from Linux requires `wine` installed on
  the host.
- If `npm` blocks package install scripts (e.g. npm 12+), run
  `node node_modules/electron/install.js` once to download the Electron binary.
- `release/` is gitignored so large desktop binaries are not committed.

## Deploying

`wrangler.toml` publishes `./dist` as Cloudflare static assets:

```bash
npx wrangler deploy
```

> Not yet verified end to end on Cloudflare. In particular, confirm that
> `/zh/` resolves to `dist/zh/index.html` under your assets configuration.

## Adding a locale

1. Add the language code to `Language` in `types.ts`.
2. Create `i18n/<code>.ts` implementing `Translations` (the compiler will list
   anything missing).
3. Register it in `i18n/index.ts` — `LANGUAGES` and `TEXTS`.

`localePath()` keeps `DEFAULT_LANGUAGE` at the root and gives every other
locale its own directory. Routing, prerendering, hreflang and the sitemap all
derive from that list, so no other file needs touching.

## Project structure

```
├── build/
│   ├── icon.svg             # Vector source for the desktop app icon
│   └── icon.png             # 512×512 PNG icon used by electron-builder
├── components/
│   ├── BottomSheet.tsx      # Slide-up settings panel for small screens
│   ├── Button.tsx           # Shared button
│   ├── GifPreview.tsx       # Frame-by-frame animation player
│   ├── HelpModal.tsx        # Steps dialog (Esc to close, focus-trapped)
│   ├── ImageUploader.tsx    # Drag-and-drop / keyboard-accessible file input
│   ├── LandingSections.tsx  # Features, how-to, use cases, privacy, FAQ
│   ├── LanguagePicker.tsx   # Crawlable locale link menu (in-memory on desktop)
│   ├── PresetInput.tsx      # Numeric input with quick-select presets
│   ├── SlicePreview.tsx     # Interactive grid with drag-to-center and guides
│   └── TrimControl.tsx      # Edge-trim slider + numeric input
├── electron/
│   ├── main.cjs             # Electron main process window & external links
│   └── preload.cjs          # Context-isolated desktop bridge
├── hooks/
│   ├── useDialogBehaviour.ts # Esc, focus trap, scroll lock, focus restore
│   └── useMediaQuery.ts     # Viewport breakpoint hook
├── i18n/
│   ├── en.ts, zh.ts, zh-Hant.ts, ja.ts, ko.ts, es.ts
│   └── index.ts             # Locale list, path helpers
├── scripts/
│   └── prerender.mjs        # Per-locale HTML, sitemap.xml, robots.txt
├── types/
│   └── gifenc.d.ts          # Type declarations for gifenc
├── utils/
│   ├── gifExport.ts         # Animated GIF encoding and download
│   └── imageProcessing.ts   # Canvas slicing, blob lifecycle, ZIP export
├── App.tsx                  # Application shell and editor
├── entry-server.tsx         # SSR entry used by the prerender step
├── index.tsx                # Client entry (hydrates the prerendered shell)
├── index.html               # Template with SEO and app markers
├── styles.css               # Tailwind layers and global styles
├── types.ts                 # Shared interfaces
├── tailwind.config.js
├── vite.config.ts           # Client build
└── vite.config.ssr.ts       # SSR build for prerendering
```

## Notes

- Slice files are named `slice_<row>_<col>` counting from zero, inside a
  `slices/` folder in the ZIP.
- Cells are computed with `Math.floor`, so sheets whose dimensions do not divide
  evenly lose the remainder at the right and bottom edges.
- Animated GIFs are read as a single frame.

## Licencia

SpriteCutter — proyecto original © 2025–2026 [oslook](https://github.com/oslook/sprite-cutter).
Modificaciones y mejoras de este fork — © 2026 [Bleutecmedia](https://bleutecmedia.com/).
Se distribuye bajo la [Licencia MIT](LICENSE).

---

Créditos: [Bleutecmedia](https://bleutecmedia.com/) — Software, Tecnología
y Redes Sociales. Basado en [oslook/sprite-cutter](https://github.com/oslook/sprite-cutter).