import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { StudioTheme } from '../camera/studioModes';

export type ClinicalTheme = StudioTheme;
export type HemineglectMode = 'off' | 'left' | 'right';
export type TextScale = '100' | '115' | '130';

export interface AccessibilitySettings {
  theme: ClinicalTheme;
  hemineglect: HemineglectMode;
  textScale: TextScale;
  calmMotion: boolean;
  solidSurfaces: boolean;
}

const STORAGE_KEY = 'kinesis-a11y-v4';

const DEFAULT_SETTINGS: AccessibilitySettings = {
  theme: 'light',
  hemineglect: 'off',
  textScale: '100',
  calmMotion: false,
  solidSurfaces: false,
};

function isClinicalTheme(value: unknown): value is ClinicalTheme {
  return (
    value === 'light' ||
    value === 'dark' ||
    value === 'photophobia' ||
    value === 'high_contrast'
  );
}

function isHemineglectMode(value: unknown): value is HemineglectMode {
  return value === 'off' || value === 'left' || value === 'right';
}

function isTextScale(value: unknown): value is TextScale {
  return value === '100' || value === '115' || value === '130';
}

function loadInitialSettings(): AccessibilitySettings {
  if (typeof window === 'undefined') return DEFAULT_SETTINGS;

  let stored: Partial<AccessibilitySettings> = {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (isClinicalTheme(parsed.theme)) stored.theme = parsed.theme;
      if (isHemineglectMode(parsed.hemineglect)) stored.hemineglect = parsed.hemineglect;
      if (isTextScale(parsed.textScale)) stored.textScale = parsed.textScale;
      if (typeof parsed.calmMotion === 'boolean') stored.calmMotion = parsed.calmMotion;
      if (typeof parsed.solidSurfaces === 'boolean') stored.solidSurfaces = parsed.solidSurfaces;
    } else {
      // Honor legacy theme key if present
      const legacy = window.localStorage.getItem('kinesis-studio-theme');
      if (legacy === 'dark' || legacy === 'light') stored.theme = legacy;
    }
  } catch {
    // Ignore storage restriction
  }

  const prefersReducedMotion =
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const prefersReducedTransparency =
    window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches ?? false;
  const prefersMoreContrast =
    window.matchMedia?.('(prefers-contrast: more)').matches ?? false;

  return {
    theme: stored.theme ?? (prefersMoreContrast ? 'high_contrast' : DEFAULT_SETTINGS.theme),
    hemineglect: stored.hemineglect ?? DEFAULT_SETTINGS.hemineglect,
    textScale: stored.textScale ?? DEFAULT_SETTINGS.textScale,
    calmMotion: stored.calmMotion ?? prefersReducedMotion,
    solidSurfaces: stored.solidSurfaces ?? prefersReducedTransparency,
  };
}

export interface AccessibilityContextValue {
  settings: AccessibilitySettings;
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  setTheme: (theme: ClinicalTheme) => void;
  setHemineglect: (mode: HemineglectMode) => void;
  setTextScale: (scale: TextScale) => void;
  setCalmMotion: (calm: boolean) => void;
  setSolidSurfaces: (solid: boolean) => void;
  applyLowGlarePreset: () => void;
  applyHemineglectPreset: (side: 'left' | 'right') => void;
  resetDefaults: () => void;
}

const AccessibilityContext = createContext<AccessibilityContextValue | null>(null);

export const THEME_LABELS: Record<ClinicalTheme, string> = {
  light: 'Alabaster Studio',
  dark: 'Obsidian Clinic',
  photophobia: 'Warm Amber Low-Glare',
  high_contrast: 'High Contrast',
};

const THEME_META_COLORS: Record<ClinicalTheme, string> = {
  light: '#f4f3ef',
  dark: '#090c0f',
  photophobia: '#16110c',
  high_contrast: '#000000',
};

export function AccessibilityProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AccessibilitySettings>(loadInitialSettings);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings.theme;
    root.dataset.hemineglect = settings.hemineglect;
    root.dataset.textScale = settings.textScale;
    root.dataset.calmMotion = settings.calmMotion ? 'true' : 'false';
    root.dataset.solidSurfaces = settings.solidSurfaces ? 'true' : 'false';

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', THEME_META_COLORS[settings.theme]);
    }

    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage restriction
    }
  }, [settings]);

  const setTheme = useCallback((theme: ClinicalTheme) => {
    setSettings((prev) => ({ ...prev, theme }));
  }, []);

  const setHemineglect = useCallback((hemineglect: HemineglectMode) => {
    setSettings((prev) => ({ ...prev, hemineglect }));
  }, []);

  const setTextScale = useCallback((textScale: TextScale) => {
    setSettings((prev) => ({ ...prev, textScale }));
  }, []);

  const setCalmMotion = useCallback((calmMotion: boolean) => {
    setSettings((prev) => ({ ...prev, calmMotion }));
  }, []);

  const setSolidSurfaces = useCallback((solidSurfaces: boolean) => {
    setSettings((prev) => ({ ...prev, solidSurfaces }));
  }, []);

  const applyLowGlarePreset = useCallback(() => {
    setSettings((prev) => ({
      ...prev,
      theme: 'photophobia',
      calmMotion: true,
      textScale: '115',
    }));
  }, []);

  const applyHemineglectPreset = useCallback((side: 'left' | 'right') => {
    setSettings((prev) => ({
      ...prev,
      hemineglect: prev.hemineglect === side ? 'off' : side,
      textScale: '115',
    }));
  }, []);

  const resetDefaults = useCallback(() => {
    setSettings(DEFAULT_SETTINGS);
  }, []);

  const value = useMemo<AccessibilityContextValue>(
    () => ({
      settings,
      drawerOpen,
      setDrawerOpen,
      setTheme,
      setHemineglect,
      setTextScale,
      setCalmMotion,
      setSolidSurfaces,
      applyLowGlarePreset,
      applyHemineglectPreset,
      resetDefaults,
    }),
    [
      applyLowGlarePreset,
      applyHemineglectPreset,
      drawerOpen,
      resetDefaults,
      setCalmMotion,
      setHemineglect,
      setSolidSurfaces,
      setTextScale,
      setTheme,
      settings,
    ],
  );

  return (
    <AccessibilityContext.Provider value={value}>
      {children}
    </AccessibilityContext.Provider>
  );
}

export function useAccessibility(): AccessibilityContextValue {
  const ctx = useContext(AccessibilityContext);
  if (!ctx) {
    throw new Error('useAccessibility must be used inside AccessibilityProvider');
  }
  return ctx;
}
