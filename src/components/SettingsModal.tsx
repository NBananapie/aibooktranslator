"use client";

import React, { useState, useEffect } from 'react';
import {
  useAppContext,
  PROVIDER_LABELS,
  THINKING_LEVEL_OPTIONS,
} from '@/context/AppContext';
import { LlmProviderType, ThinkingLevelType } from '@/lib/db';
import { useToast } from '@/components/Toast';
import styles from '@/app/page.module.css';
import {
  X,
  RefreshCw,
  Check,
  ChevronDown,
  ChevronUp,
  Trash2,
} from 'lucide-react';

const LIVE_VOICE_OPTIONS = [
  { value: 'Fola', label: 'Fola · 自然沉稳' },
  { value: 'Aoede', label: 'Aoede · 柔和清晰' },
  { value: 'Puck', label: 'Puck · 明朗轻快' },
  { value: 'Kore', label: 'Kore · 知性干练' },
  { value: 'Charon', label: 'Charon · 深沉醇厚' },
];

export interface SettingsModalProps {
  isOpen: boolean;
  initialProvider?: LlmProviderType;
  onClose: () => void;
}

export function SettingsModal({ isOpen, initialProvider, onClose }: SettingsModalProps) {
  const {
    userProfile,
    llmSettings,
    saveLlmSettings,
    modelCatalogs,
    catalogLoading,
    loadCatalogForProvider,
  } = useAppContext();
  const { showToast } = useToast();

  const [tab, setTab] = useState<LlmProviderType>(initialProvider || llmSettings.provider);
  const [gcpModel, setGcpModel] = useState(llmSettings.gcpModel);
  const [aistudioModel, setAistudioModel] = useState(llmSettings.aistudioModel);
  const [aistudioKeyDraft, setAistudioKeyDraft] = useState('');
  const [agnesModel, setAgnesModel] = useState(llmSettings.agnesModel);
  const [agnesBaseUrl, setAgnesBaseUrl] = useState(llmSettings.agnesBaseUrl);
  const [agnesKeyDraft, setAgnesKeyDraft] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevelType>(llmSettings.thinkingLevel);
  const [liveVoice, setLiveVoice] = useState(llmSettings.liveVoice);
  const [customPrompt, setCustomPrompt] = useState(llmSettings.customPrompt);
  const [showCustomPrompt, setShowCustomPrompt] = useState(false);
  const [useCustomModelInput, setUseCustomModelInput] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [catalogMsg, setCatalogMsg] = useState('');

  const isBackdropMouseDownRef = React.useRef(false);

  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      const targetTab = initialProvider || llmSettings.provider;
      setTab(targetTab);
      setGcpModel(llmSettings.gcpModel);
      setAistudioModel(llmSettings.aistudioModel);
      setAistudioKeyDraft('');
      setAgnesModel(llmSettings.agnesModel);
      setAgnesBaseUrl(llmSettings.agnesBaseUrl || 'https://apihub.agnes-ai.com/v1');
      setAgnesKeyDraft('');
      setThinkingLevel(llmSettings.thinkingLevel);
      setLiveVoice(llmSettings.liveVoice || 'Fola');
      setCustomPrompt(llmSettings.customPrompt || '');
      setShowCustomPrompt(Boolean(llmSettings.customPrompt?.trim()));
      setUseCustomModelInput(false);
      setCatalogMsg('');
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    if (modelCatalogs[tab].length === 0) {
      loadCatalogForProvider(tab).catch(() => undefined);
    }
  }, [isOpen, tab, modelCatalogs, loadCatalogForProvider]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const currentCatalog = modelCatalogs[tab] || [];
  const isLoadingCatalog = catalogLoading[tab];

  const currentModelValue =
    tab === 'agnes' ? agnesModel : tab === 'aistudio' ? aistudioModel : gcpModel;

  const setCurrentModelValue = (val: string) => {
    if (tab === 'agnes') setAgnesModel(val);
    else if (tab === 'aistudio') setAistudioModel(val);
    else setGcpModel(val);
  };

  const handleRefreshCatalog = async () => {
    setCatalogMsg('');
    try {
      // 如果用户刚填了新密钥还未保存，先落盘密钥再拉取该密钥下的真实模型列表
      if (tab === 'aistudio' && aistudioKeyDraft.trim()) {
        await saveLlmSettings({ aistudioApiKey: aistudioKeyDraft.trim() });
        setAistudioKeyDraft('');
      } else if (tab === 'agnes' && (agnesKeyDraft.trim() || agnesBaseUrl !== llmSettings.agnesBaseUrl)) {
        await saveLlmSettings({
          ...(agnesKeyDraft.trim() ? { agnesApiKey: agnesKeyDraft.trim() } : {}),
          agnesBaseUrl: agnesBaseUrl.trim() || 'https://apihub.agnes-ai.com/v1',
        });
        setAgnesKeyDraft('');
      }
      const res = await loadCatalogForProvider(tab, true);
      if (res.error) {
        setCatalogMsg(res.error);
      } else {
        setCatalogMsg(`已同步 ${res.models.length} 个可用模型`);
      }
    } catch (err) {
      setCatalogMsg(err instanceof Error ? err.message : '刷新模型列表失败');
    }
  };

  const handleClearKey = async (target: 'aistudio' | 'agnes') => {
    try {
      if (target === 'aistudio') {
        await saveLlmSettings({
          clearAistudioKey: true,
          ...(llmSettings.provider === 'aistudio' ? { provider: 'gcp' } : {}),
        });
      } else {
        await saveLlmSettings({
          clearAgnesKey: true,
          ...(llmSettings.provider === 'agnes' ? { provider: 'gcp' } : {}),
        });
      }
      showToast('已移除保存的密钥');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '移除密钥失败', 'error');
    }
  };

  const handleSaveAll = async () => {
    if (tab === 'aistudio' && !llmSettings.hasAistudioKey && !aistudioKeyDraft.trim()) {
      showToast('请先填入 AI Studio 密钥', 'warning');
      return;
    }
    if (tab === 'agnes' && !llmSettings.hasAgnesKey && !agnesKeyDraft.trim()) {
      showToast('请先填入 Agnes 密钥', 'warning');
      return;
    }

    setIsSaving(true);
    try {
      await saveLlmSettings({
        provider: tab,
        gcpModel: gcpModel.trim() || 'gemini-helium',
        aistudioModel: aistudioModel.trim() || 'gemini-helium',
        ...(aistudioKeyDraft.trim() ? { aistudioApiKey: aistudioKeyDraft.trim() } : {}),
        agnesBaseUrl: agnesBaseUrl.trim() || 'https://apihub.agnes-ai.com/v1',
        agnesModel: agnesModel.trim() || 'agnes-3.0-flash',
        ...(agnesKeyDraft.trim() ? { agnesApiKey: agnesKeyDraft.trim() } : {}),
        thinkingLevel,
        liveVoice,
        customPrompt,
      });
      loadCatalogForProvider(tab).catch(() => undefined);
      showToast(`已切换至 ${PROVIDER_LABELS[tab]}`, 'success');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存设置失败', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className={styles.modalOverlay}
      data-interactive-protected="true"
      onMouseDown={e => {
        isBackdropMouseDownRef.current = e.target === e.currentTarget;
      }}
      onClick={e => {
        if (e.target === e.currentTarget && isBackdropMouseDownRef.current) {
          onClose();
        }
        isBackdropMouseDownRef.current = false;
      }}
    >
      <div className={styles.modalContent} role="dialog" aria-label="模型与阅读设置" onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>模型与阅读设置</h2>
          <button
            type="button"
            className={styles.headerIconBtn}
            onClick={onClose}
            aria-label="关闭设置"
          >
            <X size={16} />
          </button>
        </div>

        {/* 三大服务通道切换 */}
        <div className={styles.modalTabs} role="tablist" aria-label="模型服务商通道">
          {(['gcp', 'aistudio', 'agnes'] as LlmProviderType[]).map(p => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={tab === p}
              className={`${styles.modalTab} ${tab === p ? styles.modalTabActive : ''}`}
              onClick={() => {
                setTab(p);
                setCatalogMsg('');
              }}
            >
              <span>{PROVIDER_LABELS[p]}</span>
              {llmSettings.provider === p && <span className={styles.activeChannelDot} />}
            </button>
          ))}
        </div>

        <div className={styles.modalBody}>
          {/* 1. 通道密钥配置（仅 AI Studio 与 Agnes 需要填写） */}
          {tab === 'aistudio' && (
            <div className={styles.formGroup}>
              <div className={styles.formLabelRow}>
                <label htmlFor="aistudio-key-input">AI Studio 密钥</label>
                {llmSettings.hasAistudioKey ? (
                  <span className={styles.savedKeyTag}>
                    <Check size={11} />
                    <span>已存 {llmSettings.aistudioKeyHint}</span>
                    <button
                      type="button"
                      className={styles.inlineClearKeyBtn}
                      onClick={() => handleClearKey('aistudio')}
                      aria-label="清除已保存的 AI Studio 密钥"
                    >
                      <Trash2 size={11} />
                    </button>
                  </span>
                ) : (
                  <a
                    href="https://aistudio.google.com/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.formExternalLink}
                  >
                    获取密钥
                  </a>
                )}
              </div>
              <input
                id="aistudio-key-input"
                name="aistudioApiKey"
                type="password"
                autoComplete="off"
                value={aistudioKeyDraft}
                onChange={e => setAistudioKeyDraft(e.target.value)}
                placeholder={
                  llmSettings.hasAistudioKey
                    ? '如需更换请输入新密钥，留空保持不变'
                    : '粘贴 AIza 开头的 Google AI Studio 密钥'
                }
              />
            </div>
          )}

          {tab === 'agnes' && (
            <>
              <div className={styles.formGroup}>
                <div className={styles.formLabelRow}>
                  <label htmlFor="agnes-key-input">Agnes 密钥</label>
                  {llmSettings.hasAgnesKey ? (
                    <span className={styles.savedKeyTag}>
                      <Check size={11} />
                      <span>已存 {llmSettings.agnesKeyHint}</span>
                      <button
                        type="button"
                        className={styles.inlineClearKeyBtn}
                        onClick={() => handleClearKey('agnes')}
                        aria-label="清除已保存的 Agnes 密钥"
                      >
                        <Trash2 size={11} />
                      </button>
                    </span>
                  ) : (
                    <a
                      href="https://apihub.agnes-ai.com"
                      target="_blank"
                      rel="noopener noreferrer"
                      className={styles.formExternalLink}
                    >
                      获取密钥
                    </a>
                  )}
                </div>
                <input
                  id="agnes-key-input"
                  name="agnesApiKey"
                  type="password"
                  autoComplete="off"
                  value={agnesKeyDraft}
                  onChange={e => setAgnesKeyDraft(e.target.value)}
                  placeholder={
                    llmSettings.hasAgnesKey
                      ? '如需更换请输入新密钥，留空保持不变'
                      : '粘贴 Agnes 或兼容服务商密钥'
                  }
                />
              </div>

              <div className={styles.formGroup}>
                <label htmlFor="agnes-url-input">接口地址</label>
                <input
                  id="agnes-url-input"
                  name="agnesBaseUrl"
                  type="text"
                  value={agnesBaseUrl}
                  onChange={e => setAgnesBaseUrl(e.target.value)}
                  placeholder="https://apihub.agnes-ai.com/v1"
                />
              </div>
            </>
          )}

          {/* 2. 最新模型选择器 + 自定义输入 */}
          <div className={styles.formGroup}>
            <div className={styles.formLabelRow}>
              <label htmlFor="active-model-select">选择模型</label>
              <button
                type="button"
                className={styles.ctxTextActionBtn}
                onClick={handleRefreshCatalog}
                disabled={isLoadingCatalog}
              >
                <RefreshCw size={11} className={isLoadingCatalog ? styles.spinAnim : ''} />
                <span>{isLoadingCatalog ? '同步中...' : '刷新最新列表'}</span>
              </button>
            </div>

            {currentCatalog.length > 0 && (
              <select
                id="active-model-select"
                name="modelSelect"
                value={
                  !useCustomModelInput && currentCatalog.some(m => m.id === currentModelValue)
                    ? currentModelValue
                    : '__custom__'
                }
                onChange={e => {
                  if (e.target.value === '__custom__') {
                    setUseCustomModelInput(true);
                  } else {
                    setUseCustomModelInput(false);
                    setCurrentModelValue(e.target.value);
                  }
                }}
                className={styles.settingsSelect}
              >
                {currentCatalog.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.badge ? `${m.label} — ${m.badge}` : m.label}
                  </option>
                ))}
                <option value="__custom__">自定义模型 ID...</option>
              </select>
            )}

            {(useCustomModelInput ||
              currentCatalog.length === 0 ||
              !currentCatalog.some(m => m.id === currentModelValue)) && (
              <input
                id="custom-model-id-input"
                name="customModelId"
                type="text"
                aria-label="自定义模型名称"
                value={currentModelValue}
                onChange={e => setCurrentModelValue(e.target.value)}
                placeholder="输入新发布的模型 ID，例如 gemini-4-neon"
              />
            )}
            {catalogMsg && <p className={styles.settingsHint}>{catalogMsg}</p>}
          </div>

          {/* 3. 思考深度 */}
          <div className={styles.formGroup}>
            <label>思考深度</label>
            <div className={styles.thinkingSegmentBar} role="radiogroup" aria-label="思考深度">
              {THINKING_LEVEL_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={thinkingLevel === opt.value}
                  className={`${styles.thinkingSegmentBtn} ${
                    thinkingLevel === opt.value ? styles.thinkingSegmentBtnActive : ''
                  }`}
                  onClick={() => setThinkingLevel(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 4. 语音音色 */}
          <div className={styles.formGroup}>
            <label htmlFor="live-voice-select">语音对谈音色</label>
            <select
              id="live-voice-select"
              name="liveVoice"
              value={liveVoice}
              onChange={e => setLiveVoice(e.target.value)}
              className={styles.settingsSelect}
            >
              {LIVE_VOICE_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* 5. 可选翻译风格补充（轻量文字展开链，与上方下拉框明确区分） */}
          <button
            type="button"
            className={styles.subtleCollapseTrigger}
            onClick={() => setShowCustomPrompt(prev => !prev)}
          >
            {showCustomPrompt ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            <span>自定义翻译要求 · 选填{customPrompt.trim() ? '（已填写）' : ''}</span>
          </button>

          {showCustomPrompt && (
            <div className={styles.advancedPanel}>
              <textarea
                id="custom-prompt-textarea"
                name="customPrompt"
                aria-label="自定义翻译要求"
                rows={3}
                value={customPrompt}
                onChange={e => setCustomPrompt(e.target.value)}
                placeholder="留空则根据读物类型自动适配流畅书稿或严谨文献译法；也可在此输入特定文风偏好..."
                className={styles.cleanTextarea}
              />
            </div>
          )}
        </div>

        <div className={styles.modalActionsSplit}>
          <span className={styles.modalFooterAccount}>
            {userProfile?.email ? `同步账号：${userProfile.email}` : ''}
          </span>
          <div className={styles.modalActionsRight}>
            <button type="button" className={styles.btnSecondary} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className={styles.btn}
              onClick={handleSaveAll}
              disabled={isSaving}
            >
              {isSaving ? '保存中...' : `使用 ${PROVIDER_LABELS[tab]} 并保存`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
