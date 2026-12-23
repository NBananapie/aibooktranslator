"use client";

import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { ModelTier } from '@/lib/db';
import { fetchCurrentUser, UserProfile } from '@/lib/apiClient';

export interface AppSettings {
  modelTier: ModelTier;
  liveVoice: string;
  customPrompt: string;
}

export type ReaderFontFamily = 'serif' | 'sans';
export type PreloadCountOption = 0 | 1 | 2 | 4;

export const DEFAULT_SETTINGS: AppSettings = {
  modelTier: 'fast',
  liveVoice: 'Fola',
  customPrompt: '',
};

export const DEFAULT_FONT_SIZE = 16;

interface AppContextType {
  userProfile: UserProfile | null;
  profileError: string;
  refreshProfile: () => Promise<void>;
  settings: AppSettings;
  setSettings: (settings: AppSettings) => void;
  setModelTier: (tier: ModelTier) => void;
  theme: 'dark' | 'light';
  setTheme: (theme: 'dark' | 'light') => void;
  toggleTheme: () => void;
  fontSize: number;
  setFontSize: (size: number | ((prev: number) => number)) => void;
  readerFont: ReaderFontFamily;
  setReaderFont: (font: ReaderFontFamily) => void;
  preloadCount: PreloadCountOption;
  setPreloadCount: (count: PreloadCountOption) => void;
  dimPdfInDark: boolean;
  setDimPdfInDark: (dim: boolean) => void;
  autoAppendCompanionPage: boolean;
  setAutoAppendCompanionPage: (auto: boolean) => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export function AppProvider({ children }: { children: ReactNode }) {
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [profileError, setProfileError] = useState<string>('');
  const [settings, setSettingsState] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [theme, setThemeState] = useState<'dark' | 'light'>('light');
  const [fontSize, setFontSizeState] = useState<number>(DEFAULT_FONT_SIZE);
  const [readerFont, setReaderFontState] = useState<ReaderFontFamily>('serif');
  const [preloadCount, setPreloadCountState] = useState<PreloadCountOption>(2);
  const [dimPdfInDark, setDimPdfInDarkState] = useState<boolean>(true);
  const [autoAppendCompanionPage, setAutoAppendCompanionPageState] = useState<boolean>(true);
  const [isLoaded, setIsLoaded] = useState(false);

  const refreshProfile = async () => {
    try {
      const profile = await fetchCurrentUser();
      setUserProfile(profile);
      setProfileError('');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : '无法连接文献后端服务');
    }
  };

  useEffect(() => {
    const rawSettings = localStorage.getItem('literature_workbench_settings');
    let loaded = DEFAULT_SETTINGS;
    if (rawSettings) {
      try {
        const parsed = JSON.parse(rawSettings) as Partial<AppSettings>;
        loaded = {
          modelTier: parsed.modelTier === 'deep' ? 'deep' : 'fast',
          liveVoice: parsed.liveVoice?.trim() || 'Fola',
          customPrompt: parsed.customPrompt || '',
        };
      } catch {
        loaded = DEFAULT_SETTINGS;
      }
    }

    const savedTheme = localStorage.getItem('app_theme');
    const initialTheme: 'light' | 'dark' =
      savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : 'light';
    document.documentElement.setAttribute('data-theme', initialTheme);

    const savedFontSize = parseFloat(localStorage.getItem('reader_font_size') || '');
    const initialFontSize =
      !isNaN(savedFontSize) && savedFontSize >= 12 && savedFontSize <= 32
        ? savedFontSize
        : DEFAULT_FONT_SIZE;

    const savedFont = localStorage.getItem('reader_font_family');
    const initialFont: ReaderFontFamily =
      savedFont === 'sans' || savedFont === 'serif' ? savedFont : 'serif';

    const savedPreload = Number(localStorage.getItem('reader_preload_count'));
    const initialPreload: PreloadCountOption =
      savedPreload === 0 || savedPreload === 1 || savedPreload === 2 || savedPreload === 4
        ? savedPreload
        : 2;

    const savedDim = localStorage.getItem('reader_dim_pdf_dark');
    const initialDim = savedDim === null ? true : savedDim === 'true';

    const savedAutoAppend = localStorage.getItem('reader_auto_append_companion');
    const initialAutoAppend = savedAutoAppend === null ? true : savedAutoAppend === 'true';

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSettingsState(loaded);
    setThemeState(initialTheme);
    setFontSizeState(initialFontSize);
    setReaderFontState(initialFont);
    setPreloadCountState(initialPreload);
    setDimPdfInDarkState(initialDim);
    setAutoAppendCompanionPageState(initialAutoAppend);
    setIsLoaded(true);

    refreshProfile();
  }, []);

  const setSettings = (newSettings: AppSettings) => {
    setSettingsState(newSettings);
    localStorage.setItem('literature_workbench_settings', JSON.stringify(newSettings));
  };

  const setModelTier = (tier: ModelTier) => {
    setSettings({ ...settings, modelTier: tier });
  };

  const setTheme = (newTheme: 'dark' | 'light') => {
    setThemeState(newTheme);
    localStorage.setItem('app_theme', newTheme);
    document.documentElement.setAttribute('data-theme', newTheme);
  };

  const toggleTheme = () => {
    setTheme(theme === 'dark' ? 'light' : 'dark');
  };

  const setFontSize = (sizeOrUpdater: number | ((prev: number) => number)) => {
    setFontSizeState(prev => {
      const nextSize = typeof sizeOrUpdater === 'function' ? sizeOrUpdater(prev) : sizeOrUpdater;
      const clamped = Math.max(12, Math.min(32, Math.round(nextSize * 10) / 10));
      localStorage.setItem('reader_font_size', clamped.toString());
      return clamped;
    });
  };

  const setReaderFont = (font: ReaderFontFamily) => {
    setReaderFontState(font);
    localStorage.setItem('reader_font_family', font);
  };

  const setPreloadCount = (count: PreloadCountOption) => {
    setPreloadCountState(count);
    localStorage.setItem('reader_preload_count', String(count));
  };

  const setDimPdfInDark = (dim: boolean) => {
    setDimPdfInDarkState(dim);
    localStorage.setItem('reader_dim_pdf_dark', String(dim));
  };

  const setAutoAppendCompanionPage = (auto: boolean) => {
    setAutoAppendCompanionPageState(auto);
    localStorage.setItem('reader_auto_append_companion', String(auto));
  };

  if (!isLoaded) return null;

  return (
    <AppContext.Provider
      value={{
        userProfile,
        profileError,
        refreshProfile,
        settings,
        setSettings,
        setModelTier,
        theme,
        setTheme,
        toggleTheme,
        fontSize,
        setFontSize,
        readerFont,
        setReaderFont,
        preloadCount,
        setPreloadCount,
        dimPdfInDark,
        setDimPdfInDark,
        autoAppendCompanionPage,
        setAutoAppendCompanionPage,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useAppContext() {
  const context = useContext(AppContext);
  if (context === undefined) {
    throw new Error('useAppContext must be used within an AppProvider');
  }
  return context;
}
