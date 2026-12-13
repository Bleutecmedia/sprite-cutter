import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { LANGUAGES, TEXTS, languageFromPath } from './i18n';
import { Language } from './types';
import './styles.css';

const DESKTOP_LANG_KEY = 'sprite-cutter-lang';

const detectDesktopLanguage = (): Language => {
  try {
    const saved = window.localStorage.getItem(DESKTOP_LANG_KEY);
    if (saved && (LANGUAGES as readonly string[]).includes(saved)) {
      return saved as Language;
    }
  } catch {
    // Ignore storage access errors.
  }

  const nav = (navigator.language || 'en').toLowerCase();
  if (nav.startsWith('zh-tw') || nav.startsWith('zh-hk') || nav.startsWith('zh-hant')) {
    return 'zh-Hant';
  }
  if (nav.startsWith('zh')) return 'zh';
  if (nav.startsWith('ja')) return 'ja';
  if (nav.startsWith('ko')) return 'ko';
  if (nav.startsWith('es')) return 'es';
  return 'en';
};

const DesktopRoot: React.FC = () => {
  const [lang, setLang] = useState<Language>(detectDesktopLanguage);
  const texts = TEXTS[lang];

  useEffect(() => {
    document.documentElement.lang = texts.htmlLang;
    document.title = texts.title;
    try {
      window.localStorage.setItem(DESKTOP_LANG_KEY, lang);
    } catch {
      // Ignore storage access errors.
    }
  }, [lang, texts.htmlLang, texts.title]);

  return (
    <App
      lang={lang}
      texts={texts}
      isDesktopApp
      onSelectLanguage={setLang}
    />
  );
};

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Could not find root element to mount to');
}

if (window.spriteCutterDesktop?.isDesktop) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <DesktopRoot />
    </React.StrictMode>,
  );
} else {
  const lang = languageFromPath(window.location.pathname);
  const app = (
    <React.StrictMode>
      <App lang={lang} texts={TEXTS[lang]} />
    </React.StrictMode>
  );

  // The shell is prerendered at build time, so attach to it instead of throwing
  // it away — falls back to a fresh render during dev.
  if (rootElement.hasChildNodes()) {
    ReactDOM.hydrateRoot(rootElement, app);
  } else {
    ReactDOM.createRoot(rootElement).render(app);
  }
}