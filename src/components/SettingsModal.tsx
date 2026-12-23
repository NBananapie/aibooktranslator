"use client";

import React, { useState } from 'react';
import { useAppContext, AppSettings } from '@/context/AppContext';
import { useToast } from '@/components/Toast';
import styles from '@/app/page.module.css';
import {
  Sparkles,
  X,
  ShieldCheck,
  Radio,
  RotateCcw,
} from 'lucide-react';

const LIVE_VOICE_OPTIONS = [
  { value: 'Fola', label: 'Fola（默认自然学者音色）' },
  { value: 'Aoede', label: 'Aoede（清晰柔和女声）' },
  { value: 'Puck', label: 'Puck（轻快明朗男声）' },
  { value: 'Kore', label: 'Kore（沉稳知性音色）' },
  { value: 'Charon', label: 'Charon（深沉讲席音色）' },
];

export interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function SettingsModal({ isOpen, onClose }: SettingsModalProps) {
  const { userProfile, settings, setSettings } = useAppContext();
  const { showToast } = useToast();

  const [formSettings, setFormSettings] = useState<AppSettings>(settings);
  const isBackdropMouseDownRef = React.useRef(false);

  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setFormSettings(settings);
    }
  }

  if (!isOpen) return null;

  const handleSave = () => {
    setSettings(formSettings);
    showToast('研读模型与语音偏好已保存', 'success');
    onClose();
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
      <div className={styles.modalContent} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <div>
            <h2 className={styles.modalTitle}>个人账号额度与研读引擎偏好</h2>
            <p className={styles.modalSubtitle}>
              文献存储、多端同步与大模型额度已由私有 GCP 后端统一托管，多设备登录即用
            </p>
          </div>
          <button
            type="button"
            className={styles.headerIconBtn}
            onClick={onClose}
            aria-label="关闭设置"
          >
            <X size={16} />
          </button>
        </div>

        <div className={styles.modalBody}>
          {/* 1. 私有身份与额度状态 */}
          <div className={styles.accountStatusBox}>
            <div className={styles.accountStatusHeader}>
              <ShieldCheck size={15} style={{ color: 'var(--accent-emerald)' }} />
              <span>Cloudflare Access 私有保护已开启</span>
            </div>
            <div className={styles.accountStatusMeta}>
              <div>
                <span>当前账号：</span>
                <strong>{userProfile?.email || '正在验证会话...'}</strong>
              </div>
              <div>
                <span>额度通道：</span>
                <strong>
                  {userProfile?.quotaMode === 'gcp-enterprise'
                    ? 'GCP 项目原生额度 (Vertex AI)'
                    : 'Google AI Studio 托管密钥 (Secret Manager)'}
                </strong>
              </div>
              <div>
                <span>实时语音模型：</span>
                <strong>{userProfile?.models.live || 'gemini-live-1'}</strong>
              </div>
            </div>
          </div>

          {/* 2. 默认模型档位 */}
          <div className={styles.formGroup}>
            <label>翻译、视觉公式 OCR 与 ADK 研读默认档位</label>
            <div className={styles.presetGrid}>
              <button
                type="button"
                className={`${styles.presetBtn} ${
                  formSettings.modelTier === 'fast' ? styles.presetBtnActive : ''
                }`}
                onClick={() => setFormSettings(prev => ({ ...prev, modelTier: 'fast' }))}
              >
                <Sparkles size={12} style={{ marginRight: '5px', verticalAlign: '-1px' }} />
                <span>快读高效档 ({userProfile?.models.fast || 'gemini-helium'})</span>
              </button>
              <button
                type="button"
                className={`${styles.presetBtn} ${
                  formSettings.modelTier === 'deep' ? styles.presetBtnActive : ''
                }`}
                onClick={() => setFormSettings(prev => ({ ...prev, modelTier: 'deep' }))}
              >
                <Sparkles size={12} style={{ marginRight: '5px', verticalAlign: '-1px' }} />
                <span>深度推理档 ({userProfile?.models.deep || 'gemini-4-carbon'})</span>
              </button>
            </div>
            <p className={styles.settingsHint}>
              快读档适合日常高速连译与公式扫描；深度推理档适合复杂数学证明与跨章节批判性审阅（也可在阅读器顶栏随时一键切换）。
            </p>
          </div>

          {/* 3. Gemini Live 1 伴读音色 */}
          <div className={styles.formGroup}>
            <label>
              <Radio size={12} style={{ marginRight: '5px', verticalAlign: '-1px' }} />
              <span>Gemini Live 1 实时语音音色</span>
            </label>
            <select
              value={formSettings.liveVoice}
              onChange={e => setFormSettings(prev => ({ ...prev, liveVoice: e.target.value }))}
              className={styles.settingsSelect}
            >
              {LIVE_VOICE_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* 4. 自定义学术翻译补充指令 */}
          <div className={styles.formGroup}>
            <div className={styles.formLabelRow}>
              <label>自定义学科翻译指令（可选，留空使用内置学术公式保留提示词）</label>
              {formSettings.customPrompt && (
                <button
                  type="button"
                  className={styles.ctxTextActionBtn}
                  onClick={() => setFormSettings(prev => ({ ...prev, customPrompt: '' }))}
                >
                  <RotateCcw size={11} />
                  <span>恢复内置学术提示词</span>
                </button>
              )}
            </div>
            <textarea
              rows={3}
              value={formSettings.customPrompt}
              onChange={e => setFormSettings(prev => ({ ...prev, customPrompt: e.target.value }))}
              placeholder="例如：本文属于量化金融/生物信息学方向，请保留特定专业缩写并采用严谨学术文风..."
            />
          </div>
        </div>

        <div className={styles.modalActions}>
          <button type="button" className={styles.btnSecondary} onClick={onClose}>
            取消
          </button>
          <button type="button" className={styles.btn} onClick={handleSave}>
            保存偏好
          </button>
        </div>
      </div>
    </div>
  );
}
