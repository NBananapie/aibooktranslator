"use client";

import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { LlmProviderType, ThinkingLevelType } from '@/lib/db';
import {
  fetchCurrentUser,
  fetchLlmSettings,
  fetchModelCatalog,
  ModelCatalogResponse,
  ModelOptionItem,
  updateLlmSettingsRemote,
  UserLlmSettings,
  UserLlmSettingsPatch,
  UserProfile,
} from '@/lib/apiClient';

export type ReaderFontFamily = 'serif' | 'sans';
export type PreloadCountOption = 0 | 1 | 2 | 3 | 4;

export const DEFAULT_LLM_SETTINGS: UserLlmSettings = {
  provider: 'gcp',
  gcpModel: 'gemini-helium',
  hasAistudioKey: false,
  aistudioKeyHint: '',
  aistudioModel: 'gemini-helium',
  hasAgnesKey: false,
  agnesKeyHint: '',
  agnesBaseUrl: 'https://apihub.agnes-ai.com/v1',
  agnesModel: 'agnes-3.0-flash',
  thinkingLevel: 'auto',
  liveVoice: 'Fola',
  customPrompt: '',
};

export const THINKING_LEVEL_OPTIONS: { value: ThinkingLevelType; label: string; short: string }[] = [
  { value: 'auto', label: '自动', short: '' },
  { value: 'minimal', label: '极速', short: '极速' },
  { value: 'low', label: '轻度', short: '轻思' },
  { value: 'medium', label: '均衡', short: '均衡' },
  { value: 'high', label: '深度', short: '深思' },
];

export const PROVIDER_LABELS: Record<LlmProviderType, string> = {
  gcp: 'Google Cloud',
  aistudio: 'AI Studio',
  agnes: 'Agnes',
};

export const DEFAULT_FONT_SIZE = 16;

export function getActiveModelId(s: UserLlmSettings): string {
  if (s.provider === 'agnes') return s.agnesModel || 'agnes-3.0-flash';
  if (s.provider === 'aistudio') return s.aistudioModel || 'gemini-helium';
  return s.gcpModel || 'gemini-helium';
}

export function formatShortModelDisplay(
  s: UserLlmSettings,
  catalog: ModelOptionItem[] = []
): string {
  const modelId = getActiveModelId(s);
  const matched = catalog.find(m => m.id === modelId);
  let shortName = matched?.label || modelId;
  shortName = shortName.replace(/^Gemini\s+/i, '').replace(/^Agnes\s+/i, 'Agnes ');
  if (shortName.length > 18) {
    shortName = shortName.slice(0, 17) + '…';
  }
  const thinkingShort =
    THINKING_LEVEL_OPTIONS.find(t => t.value === s.thinkingLevel)?.short || '';
  return thinkingShort ? `${shortName} · ${thinkingShort}` : shortName;
}

interface AppContextType {
  userProfile: UserProfile | null;
  profileError: string;
  refreshProfile: () => Promise<void>;
  llmSettings: UserLlmSettings;
  saveLlmSettings: (patch: UserLlmSettingsPatch) => Promise<UserLlmSettings>;
  activeModelId: string;
  activeModelShortLabel: string;
  modelCatalogs: Record<LlmProviderType, ModelOptionItem[]>;
  catalogLoading: Record<LlmProviderType, boolean>;
  loadCatalogForProvider: (
    provider: LlmProviderType,
    refresh?: boolean
  ) => Promise<ModelCatalogResponse>;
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
  const [llmSettings, setLlmSettings] = useState<UserLlmSettings>(DEFAULT_LLM_SETTINGS);
  const [modelCatalogs, setModelCatalogs] = useState<Record<LlmProviderType, ModelOptionItem[]>>({
    gcp: [],
    aistudio: [],
    agnes: [],
  });
  const [catalogLoading, setCatalogLoading] = useState<Record<LlmProviderType, boolean>>({
    gcp: false,
    aistudio: false,
    agnes: false,
  });

  const [theme, setThemeState] = useState<'dark' | 'light'>('light');
  const [fontSize, setFontSizeState] = useState<number>(DEFAULT_FONT_SIZE);
  const [readerFont, setReaderFontState] = useState<ReaderFontFamily>('serif');
  const [preloadCount, setPreloadCountState] = useState<PreloadCountOption>(2);
  const [dimPdfInDark, setDimPdfInDarkState] = useState<boolean>(true);
  const [autoAppendCompanionPage, setAutoAppendCompanionPageState] = useState<boolean>(true);
  const [isLoaded, setIsLoaded] = useState(false);

  const loadCatalogForProvider = useCallback(
    async (provider: LlmProviderType, refresh = false): Promise<ModelCatalogResponse> => {
      setCatalogLoading(prev => ({ ...prev, [provider]: true }));
      try {
        const res = await fetchModelCatalog(provider, refresh);
        setModelCatalogs(prev => ({ ...prev, [provider]: res.models }));
        return res;
      } finally {
        setCatalogLoading(prev => ({ ...prev, [provider]: false }));
      }
    },
    []
  );

  const refreshProfile = useCallback(async () => {
    try {
      const [profile, remoteSettings] = await Promise.all([
        fetchCurrentUser(),
        fetchLlmSettings(),
      ]);
      setUserProfile(profile);
      setLlmSettings(remoteSettings);
      localStorage.setItem('reader_llm_settings_cache', JSON.stringify(remoteSettings));
      setProfileError('');
      loadCatalogForProvider(remoteSettings.provider).catch(() => undefined);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : '无法连接服务');
    }
  }, [loadCatalogForProvider]);

  useEffect(() => {
    const cachedRaw = localStorage.getItem('reader_llm_settings_cache');
    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw) as Partial<UserLlmSettings>;
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setLlmSettings({ ...DEFAULT_LLM_SETTINGS, ...parsed });
      } catch {
        // 忽略损坏缓存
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
      savedPreload === 0 ||
      savedPreload === 1 ||
      savedPreload === 2 ||
      savedPreload === 3 ||
      savedPreload === 4
        ? savedPreload
        : 2;

    const savedDim = localStorage.getItem('reader_dim_pdf_dark');
    const initialDim = savedDim === null ? true : savedDim === 'true';

    const savedAutoAppend = localStorage.getItem('reader_auto_append_companion');
    const initialAutoAppend = savedAutoAppend === null ? true : savedAutoAppend === 'true';

    setThemeState(initialTheme);
    setFontSizeState(initialFontSize);
    setReaderFontState(initialFont);
    setPreloadCountState(initialPreload);
    setDimPdfInDarkState(initialDim);
    setAutoAppendCompanionPageState(initialAutoAppend);
    setIsLoaded(true);

    refreshProfile();
  }, [refreshProfile]);

  const saveLlmSettings = useCallback(async (patch: UserLlmSettingsPatch) => {
    // 乐观更新非密钥字段，保证顶栏模型切换与思考深度切换零延迟响应
    setLlmSettings(prev => {
      const optimistic: UserLlmSettings = {
        ...prev,
        ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
        ...(patch.gcpModel !== undefined ? { gcpModel: patch.gcpModel } : {}),
        ...(patch.aistudioModel !== undefined ? { aistudioModel: patch.aistudioModel } : {}),
        ...(patch.agnesBaseUrl !== undefined ? { agnesBaseUrl: patch.agnesBaseUrl } : {}),
        ...(patch.agnesModel !== undefined ? { agnesModel: patch.agnesModel } : {}),
        ...(patch.thinkingLevel !== undefined ? { thinkingLevel: patch.thinkingLevel } : {}),
        ...(patch.liveVoice !== undefined ? { liveVoice: patch.liveVoice } : {}),
        ...(patch.customPrompt !== undefined ? { customPrompt: patch.customPrompt } : {}),
      };
      localStorage.setItem('reader_llm_settings_cache', JSON.stringify(optimistic));
      return optimistic;
    });

    const updated = await updateLlmSettingsRemote(patch);
    setLlmSettings(updated);
    localStorage.setItem('reader_llm_settings_cache', JSON.stringify(updated));
    return updated;
  }, []);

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
      const clamped = Math.max(12, Math.min(32, Math.round(nextSize)));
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

  const activeModelId = getActiveModelId(llmSettings);
  const activeModelShortLabel = formatShortModelDisplay(
    llmSettings,
    modelCatalogs[llmSettings.provider]
  );

  return (
    <AppContext.Provider
      value={{
        userProfile,
        profileError,
        refreshProfile,
        llmSettings,
        saveLlmSettings,
        activeModelId,
        activeModelShortLabel,
        modelCatalogs,
        catalogLoading,
        loadCatalogForProvider,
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
