"use client";

import React from 'react';
import styles from '@/app/page.module.css';
import { LiveCaptionItem, LiveConnectionState } from '@/hooks/useLiveCompanion';
import { TOOL_DISPLAY_LABELS } from '@/hooks/useAdkAssistant';
import { Mic, MicOff, PhoneOff, Eye, Send, Radio } from 'lucide-react';

export interface LiveVoiceBarProps {
  status: LiveConnectionState;
  errorMessage: string;
  isMuted: boolean;
  onToggleMute: () => void;
  autoSyncPageVision: boolean;
  onChangeAutoSyncVision: (enabled: boolean) => void;
  captions: LiveCaptionItem[];
  activeLiveTool: string;
  lastSyncedVisionPage: number | null;
  pageNumber: number;
  onStartLive: () => void;
  onStopLive: () => void;
  onSendPageSnapshot: () => void;
}

export function LiveVoiceBar({
  status,
  errorMessage,
  isMuted,
  onToggleMute,
  autoSyncPageVision,
  onChangeAutoSyncVision,
  captions,
  activeLiveTool,
  lastSyncedVisionPage,
  pageNumber,
  onStartLive,
  onStopLive,
  onSendPageSnapshot,
}: LiveVoiceBarProps) {
  const isConnected = status === 'connected';
  const isConnecting = status === 'connecting';

  return (
    <div className={styles.liveCabinCard}>
      <div className={styles.liveCabinHeader}>
        <div className={styles.liveCabinStatusRow}>
          <span
            className={`${styles.liveStatusDot} ${
              isConnected
                ? styles.liveStatusDotOn
                : isConnecting
                  ? styles.liveStatusDotPending
                  : ''
            }`}
          />
          <span className={styles.liveCabinTitle}>
            {isConnected
              ? isMuted
                ? '语音已静音'
                : '正在语音共读'
              : isConnecting
                ? '正在连接语音...'
                : '实时语音共读'}
          </span>
        </div>

        <div className={styles.liveCabinControls}>
          {isConnected ? (
            <>
              <button
                type="button"
                className={`${styles.liveIconBtn} ${isMuted ? styles.liveIconBtnMuted : ''}`}
                onClick={onToggleMute}
                aria-label={isMuted ? '取消静音' : '静音'}
                title={isMuted ? '取消静音' : '静音'}
              >
                {isMuted ? <MicOff size={13} /> : <Mic size={13} />}
              </button>
              <button
                type="button"
                className={styles.liveIconBtn}
                onClick={onSendPageSnapshot}
                title={`发送第 ${pageNumber} 页画面`}
              >
                <Send size={12} />
                <span>P.{pageNumber} 画面</span>
              </button>
              <button
                type="button"
                className={styles.liveStopBtn}
                onClick={onStopLive}
                title="结束语音"
              >
                <PhoneOff size={13} />
                <span>结束</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className={styles.liveStartBtn}
              onClick={onStartLive}
              disabled={isConnecting}
            >
              <Radio size={13} />
              <span>{isConnecting ? '连接中' : '开始对话'}</span>
            </button>
          )}
        </div>
      </div>

      <div className={styles.liveVisionRow}>
        <label className={styles.liveVisionToggle}>
          <input
            name="autoSyncVision"
            type="checkbox"
            checked={autoSyncPageVision}
            onChange={e => onChangeAutoSyncVision(e.target.checked)}
          />
          <Eye size={12} />
          <span>跟随翻页同步书页画面</span>
        </label>
        {isConnected && lastSyncedVisionPage && (
          <span className={styles.liveVisionSyncedTag}>P.{lastSyncedVisionPage}</span>
        )}
      </div>

      {activeLiveTool && (
        <div className={styles.liveToolRunningBar}>
          <span>{TOOL_DISPLAY_LABELS[activeLiveTool] || activeLiveTool}...</span>
        </div>
      )}

      {errorMessage && <div className={styles.liveErrorText}>{errorMessage}</div>}

      {captions.length > 0 && (
        <div className={styles.liveCaptionsBox}>
          {captions.map(item => (
            <div
              key={item.id}
              className={`${styles.liveCaptionLine} ${
                item.source === 'user' ? styles.liveCaptionUser : styles.liveCaptionModel
              }`}
            >
              <span className={styles.liveCaptionSpeaker}>
                {item.source === 'user' ? '我' : '伴读'}
              </span>
              <span className={styles.liveCaptionContent}>{item.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
