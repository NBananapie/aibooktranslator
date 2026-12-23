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
                ? 'Gemini Live 1 · 已静音'
                : 'Gemini Live 1 · 实时对谈中（支持随时打断）'
              : isConnecting
                ? '正在建立 Gemini Live 1 双向连接...'
                : 'Gemini Live 1 语音与页面视觉伴读'}
          </span>
        </div>

        <div className={styles.liveCabinControls}>
          {isConnected ? (
            <>
              <button
                type="button"
                className={`${styles.liveIconBtn} ${isMuted ? styles.liveIconBtnMuted : ''}`}
                onClick={onToggleMute}
                title={isMuted ? '取消静音' : '麦克风静音'}
              >
                {isMuted ? <MicOff size={13} /> : <Mic size={13} />}
              </button>
              <button
                type="button"
                className={styles.liveIconBtn}
                onClick={onSendPageSnapshot}
                title={`立即向助手发送第 ${pageNumber} 页图表与公式画面`}
              >
                <Send size={12} />
                <span>传 P.{pageNumber} 画面</span>
              </button>
              <button
                type="button"
                className={styles.liveStopBtn}
                onClick={onStopLive}
                title="挂断实时语音会话"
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
              <span>{isConnecting ? '连接中...' : '开启语音研讨'}</span>
            </button>
          )}
        </div>
      </div>

      <div className={styles.liveVisionRow}>
        <label className={styles.liveVisionToggle}>
          <input
            type="checkbox"
            checked={autoSyncPageVision}
            onChange={e => onChangeAutoSyncVision(e.target.checked)}
          />
          <Eye size={12} />
          <span>翻页自动同步当前 PDF 画面供讲解图表与公式</span>
        </label>
        {isConnected && lastSyncedVisionPage && (
          <span className={styles.liveVisionSyncedTag}>已看 P.{lastSyncedVisionPage}</span>
        )}
      </div>

      {activeLiveTool && (
        <div className={styles.liveToolRunningBar}>
          <span>正在调用工具：{TOOL_DISPLAY_LABELS[activeLiveTool] || activeLiveTool}</span>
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
                {item.source === 'user' ? '你' : 'Live'}
              </span>
              <span className={styles.liveCaptionContent}>{item.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
