"use client";

import { useState, useRef, useEffect, useCallback } from 'react';
import { buildLiveWebSocketUrl, UiAction } from '@/lib/apiClient';

export type LiveConnectionState = 'idle' | 'connecting' | 'connected' | 'error';

export interface LiveCaptionItem {
  id: string;
  source: 'user' | 'model';
  text: string;
  final: boolean;
}

export interface UseLiveCompanionOptions {
  paperId: string | null;
  activeSessionId: string;
  voice: string;
  pageNumber: number;
  capturePageSnapshot?: () => Promise<string>;
  onSessionBound?: (sessionId: string) => void;
  onTurnPersisted?: (sessionId: string) => void;
  onUiAction?: (action: UiAction) => void;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToInt16Array(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

export function useLiveCompanion(options: UseLiveCompanionOptions) {
  const {
    paperId,
    activeSessionId,
    voice,
    pageNumber,
    capturePageSnapshot,
    onSessionBound,
    onTurnPersisted,
    onUiAction,
  } = options;

  const [status, setStatus] = useState<LiveConnectionState>('idle');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [autoSyncPageVision, setAutoSyncPageVision] = useState<boolean>(true);
  const [captions, setCaptions] = useState<LiveCaptionItem[]>([]);
  const [activeLiveTool, setActiveLiveTool] = useState<string>('');
  const [lastSyncedVisionPage, setLastSyncedVisionPage] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const captureCtxRef = useRef<AudioContext | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const isMutedRef = useRef<boolean>(false);
  const boundSessionIdRef = useRef<string>(activeSessionId);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  const onUiActionRef = useRef(onUiAction);
  const onSessionBoundRef = useRef(onSessionBound);
  const onTurnPersistedRef = useRef(onTurnPersisted);

  useEffect(() => {
    onUiActionRef.current = onUiAction;
    onSessionBoundRef.current = onSessionBound;
    onTurnPersistedRef.current = onTurnPersisted;
  }, [onUiAction, onSessionBound, onTurnPersisted]);

  const flushPlaybackQueue = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // 忽略已结束节点
      }
    }
    activeSourcesRef.current.clear();
    if (playbackCtxRef.current) {
      nextPlayTimeRef.current = playbackCtxRef.current.currentTime;
    }
  }, []);

  const schedulePcm24kPlayback = useCallback((base64Pcm: string) => {
    const pcm16 = base64ToInt16Array(base64Pcm);
    if (pcm16.length === 0) return;

    if (!playbackCtxRef.current || playbackCtxRef.current.state === 'closed') {
      playbackCtxRef.current = new AudioContext({ sampleRate: 24000 });
      nextPlayTimeRef.current = playbackCtxRef.current.currentTime;
    }
    const ctx = playbackCtxRef.current;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => undefined);
    }

    const float32 = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) {
      float32[i] = pcm16[i] / 32768.0;
    }

    const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
    audioBuffer.getChannelData(0).set(float32);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.015, nextPlayTimeRef.current);
    source.start(startAt);
    nextPlayTimeRef.current = startAt + audioBuffer.duration;
    activeSourcesRef.current.add(source);

    source.onended = () => {
      activeSourcesRef.current.delete(source);
    };
  }, []);

  const cleanupMediaAndSocket = useCallback(() => {
    flushPlaybackQueue();
    if (workletNodeRef.current) {
      workletNodeRef.current.port.onmessage = null;
      workletNodeRef.current.disconnect();
      workletNodeRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach(t => t.stop());
      micStreamRef.current = null;
    }
    if (captureCtxRef.current && captureCtxRef.current.state !== 'closed') {
      captureCtxRef.current.close().catch(() => undefined);
    }
    captureCtxRef.current = null;

    if (playbackCtxRef.current && playbackCtxRef.current.state !== 'closed') {
      playbackCtxRef.current.close().catch(() => undefined);
    }
    playbackCtxRef.current = null;

    if (wsRef.current) {
      if (wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'stop' }));
      }
      wsRef.current.close();
      wsRef.current = null;
    }
    setActiveLiveTool('');
    setLastSyncedVisionPage(null);
  }, [flushPlaybackQueue]);

  useEffect(() => {
    return () => {
      cleanupMediaAndSocket();
    };
  }, [cleanupMediaAndSocket]);

  const sendCurrentPageSnapshot = useCallback(async () => {
    if (!capturePageSnapshot || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      const jpegDataUrl = await capturePageSnapshot();
      wsRef.current.send(
        JSON.stringify({
          type: 'page_snapshot',
          pageNumber,
          imageBase64: jpegDataUrl,
        })
      );
      setLastSyncedVisionPage(pageNumber);
    } catch (err) {
      console.warn('捕获当前页视觉快照失败', err);
    }
  }, [capturePageSnapshot, pageNumber]);

  // 开启自动视觉同步时，翻页自动发送当前页轻量 JPEG 帧（避免持续 1 FPS 烧额度）
  useEffect(() => {
    if (status !== 'connected' || !autoSyncPageVision) return;
    if (lastSyncedVisionPage === pageNumber) return;
    const timer = setTimeout(() => {
      sendCurrentPageSnapshot();
    }, 350);
    return () => clearTimeout(timer);
  }, [status, autoSyncPageVision, pageNumber, lastSyncedVisionPage, sendCurrentPageSnapshot]);

  const startLiveSession = useCallback(async () => {
    if (!paperId || status === 'connecting' || status === 'connected') return;
    setErrorMessage('');
    setCaptions([]);
    setStatus('connecting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      micStreamRef.current = stream;

      const captureCtx = new AudioContext();
      captureCtxRef.current = captureCtx;
      await captureCtx.audioWorklet.addModule('/audio-capture-processor.js');

      const sourceNode = captureCtx.createMediaStreamSource(stream);
      const workletNode = new AudioWorkletNode(captureCtx, 'pcm-16k-capture-processor');
      workletNodeRef.current = workletNode;

      // 连接静音终点以驱动音频图运行而不回放自己声音
      const silentGain = captureCtx.createGain();
      silentGain.gain.value = 0;
      sourceNode.connect(workletNode);
      workletNode.connect(silentGain);
      silentGain.connect(captureCtx.destination);

      const wsUrl = buildLiveWebSocketUrl({
        paperId,
        sessionId: activeSessionId || undefined,
        voice,
      });
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      workletNode.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
        if (isMutedRef.current || ws.readyState !== WebSocket.OPEN) return;
        ws.send(
          JSON.stringify({
            type: 'audio_chunk',
            data: arrayBufferToBase64(ev.data),
          })
        );
      };

      ws.onmessage = event => {
        try {
          const msg = JSON.parse(event.data as string) as Record<string, unknown>;
          const type = msg.type;

          if (type === 'session_ready') {
            const sid = String(msg.sessionId || '');
            boundSessionIdRef.current = sid;
            setStatus('connected');
            if (sid) onSessionBoundRef.current?.(sid);
          } else if (type === 'audio_output' && typeof msg.data === 'string') {
            schedulePcm24kPlayback(msg.data);
          } else if (type === 'interrupted') {
            flushPlaybackQueue();
          } else if (type === 'transcript' && typeof msg.text === 'string') {
            const src: 'user' | 'model' = msg.source === 'user' ? 'user' : 'model';
            const isFinal = Boolean(msg.final);
            const textChunk = msg.text;
            setCaptions(prev => {
              const last = prev[prev.length - 1];
              if (last && last.source === src && !last.final) {
                const merged = isFinal ? textChunk : src === 'model' ? `${last.text}${textChunk}` : textChunk;
                return [...prev.slice(0, -1), { ...last, text: merged, final: isFinal }].slice(-4);
              }
              return [
                ...prev,
                { id: `${Date.now()}-${Math.random()}`, source: src, text: textChunk, final: isFinal },
              ].slice(-4);
            });
          } else if (type === 'tool_call' && typeof msg.name === 'string') {
            setActiveLiveTool(msg.name);
          } else if (type === 'tool_result') {
            setActiveLiveTool('');
          } else if (type === 'ui_action' && msg.action && typeof msg.action === 'object') {
            onUiActionRef.current?.(msg.action as UiAction);
          } else if (type === 'turn_complete') {
            setCaptions(prev => prev.map(c => ({ ...c, final: true })));
            if (boundSessionIdRef.current) {
              onTurnPersistedRef.current?.(boundSessionIdRef.current);
            }
          } else if (type === 'error' && typeof msg.message === 'string') {
            setErrorMessage(msg.message);
          }
        } catch {
          // 忽略单条解析异常
        }
      };

      ws.onerror = () => {
        setErrorMessage('Gemini Live 实时连接异常，请检查网络或服务端额度');
        setStatus('error');
      };

      ws.onclose = ev => {
        cleanupMediaAndSocket();
        if (ev.code === 4401 || ev.code === 4403) {
          setErrorMessage(ev.reason || '未通过私有访问鉴权');
          setStatus('error');
        } else {
          setStatus(prev => (prev === 'error' ? 'error' : 'idle'));
        }
      };
    } catch (err) {
      cleanupMediaAndSocket();
      setErrorMessage(
        err instanceof Error ? err.message : '无法获取麦克风权限或初始化实时音频引擎'
      );
      setStatus('error');
    }
  }, [
    paperId,
    status,
    activeSessionId,
    voice,
    schedulePcm24kPlayback,
    flushPlaybackQueue,
    cleanupMediaAndSocket,
  ]);

  const stopLiveSession = useCallback(() => {
    cleanupMediaAndSocket();
    setStatus('idle');
  }, [cleanupMediaAndSocket]);

  const toggleMute = useCallback(() => {
    setIsMuted(prev => !prev);
  }, []);

  return {
    status,
    errorMessage,
    isMuted,
    toggleMute,
    autoSyncPageVision,
    setAutoSyncPageVision,
    captions,
    activeLiveTool,
    lastSyncedVisionPage,
    startLiveSession,
    stopLiveSession,
    sendCurrentPageSnapshot,
  };
}
