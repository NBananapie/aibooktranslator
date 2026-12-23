"use client";

import { useState, useRef, useEffect, useCallback } from 'react';
import { LlmProviderType, ThinkingLevelType } from '@/lib/db';
import {
  ChatMessageView,
  createPaperSession,
  deletePaperSession,
  fetchSessionDetail,
  listPaperSessions,
  SessionSummary,
  streamAdkChat,
  UiAction,
} from '@/lib/apiClient';

export interface UseAdkAssistantOptions {
  paperId: string | null;
  provider: LlmProviderType;
  model: string;
  thinkingLevel: ThinkingLevelType;
  onUiAction?: (action: UiAction) => void;
}

export const TOOL_DISPLAY_LABELS: Record<string, string> = {
  get_paper_metadata_and_toc: '查阅目录',
  search_paper_pages: '检索全书',
  read_specific_pages: '跨页调阅',
  search_user_library: '检索书架',
  save_paper_clip: '记入书摘',
  navigate_reader_to_page: '跳转书页',
  search_arxiv: '查证 ArXiv',
  search_semantic_scholar: '查证引文',
  web_search_specialist: '联网查证',
};

export function useAdkAssistant(options: UseAdkAssistantOptions) {
  const { paperId, provider, model, thinkingLevel, onUiAction } = options;

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [inputValue, setInputValue] = useState<string>('');
  const [isStreaming, setIsStreaming] = useState<boolean>(false);
  const [runningTools, setRunningTools] = useState<string[]>([]);

  const [prevPaperId, setPrevPaperId] = useState<string | null>(paperId);
  if (paperId !== prevPaperId) {
    setPrevPaperId(paperId);
    setSessions([]);
    setActiveSessionId('');
    setMessages([]);
  }

  const abortRef = useRef<AbortController | null>(null);
  const onUiActionRef = useRef(onUiAction);
  useEffect(() => {
    onUiActionRef.current = onUiAction;
  }, [onUiAction]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const loadSessionMessages = useCallback(
    async (pid: string, sid: string) => {
      if (!pid || !sid) return;
      try {
        const detail = await fetchSessionDetail(pid, sid);
        setMessages(detail.messages);
      } catch (err) {
        console.warn('读取会话历史失败', err);
      }
    },
    []
  );

  const reloadSessions = useCallback(
    async (preferredId?: string) => {
      if (!paperId) return;
      try {
        const list = await listPaperSessions(paperId);
        setSessions(list);
        const targetId =
          preferredId ||
          (list.some(s => s.id === activeSessionId) ? activeSessionId : list[0]?.id || '');
        if (targetId) {
          setActiveSessionId(targetId);
          await loadSessionMessages(paperId, targetId);
        } else {
          setActiveSessionId('');
          setMessages([]);
        }
      } catch (err) {
        console.warn('加载文献会话列表失败', err);
      }
    },
    [paperId, activeSessionId, loadSessionMessages]
  );

  useEffect(() => {
    if (!paperId) return;
    let cancelled = false;
    listPaperSessions(paperId)
      .then(async list => {
        if (cancelled) return;
        setSessions(list);
        if (list.length > 0) {
          setActiveSessionId(list[0].id);
          await loadSessionMessages(paperId, list[0].id);
        }
      })
      .catch(err => console.warn('初始化会话列表失败', err));
    return () => {
      cancelled = true;
    };
  }, [paperId, loadSessionMessages]);

  const selectSession = useCallback(
    async (sessionId: string) => {
      if (!paperId || sessionId === activeSessionId) return;
      abortRef.current?.abort();
      setIsStreaming(false);
      setRunningTools([]);
      setActiveSessionId(sessionId);
      await loadSessionMessages(paperId, sessionId);
    },
    [paperId, activeSessionId, loadSessionMessages]
  );

  const startNewSession = useCallback(
    async (title = '新对话'): Promise<string | null> => {
      if (!paperId) return null;
      abortRef.current?.abort();
      setIsStreaming(false);
      setRunningTools([]);
      const created = await createPaperSession(paperId, title);
      setSessions(prev => [created, ...prev.filter(s => s.id !== created.id)]);
      setActiveSessionId(created.id);
      setMessages([]);
      return created.id;
    },
    [paperId]
  );

  const removeSession = useCallback(
    async (sessionId: string) => {
      if (!paperId) return;
      await deletePaperSession(paperId, sessionId);
      const remaining = sessions.filter(s => s.id !== sessionId);
      setSessions(remaining);
      if (activeSessionId === sessionId) {
        const nextId = remaining[0]?.id || '';
        setActiveSessionId(nextId);
        if (nextId) {
          await loadSessionMessages(paperId, nextId);
        } else {
          setMessages([]);
        }
      }
    },
    [paperId, sessions, activeSessionId, loadSessionMessages]
  );

  const sendMessage = useCallback(
    async (params: {
      question?: string;
      contextPages: number[];
      selectedText?: string;
      selectedPage?: number;
      pageImageBase64?: string;
    }) => {
      if (!paperId || isStreaming) return;
      const text = (params.question ?? inputValue).trim();
      if (!text) return;
      if (params.question === undefined) {
        setInputValue('');
      }

      let sid = activeSessionId;
      if (!sid) {
        const created = await createPaperSession(paperId, text.slice(0, 36));
        sid = created.id;
        setSessions(prev => [created, ...prev]);
        setActiveSessionId(sid);
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const now = Date.now();
      const userMsg: ChatMessageView = {
        id: `u-${now}`,
        role: 'user',
        content: text,
        toolCalls: [],
        modality: 'text',
        createdAt: now,
      };
      const assistantMsgId = `a-${now + 1}`;
      const placeholderAssistant: ChatMessageView = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        toolCalls: [],
        modality: 'text',
        createdAt: now + 1,
      };

      setMessages(prev => [...prev, userMsg, placeholderAssistant]);
      setIsStreaming(true);
      setRunningTools([]);

      let accumulated = '';
      const invokedTools: string[] = [];

      try {
        await streamAdkChat(
          {
            paperId,
            sessionId: sid,
            message: text,
            contextPages: params.contextPages,
            selectedText: params.selectedText,
            selectedPage: params.selectedPage,
            pageImageBase64: params.pageImageBase64,
            provider,
            model,
            thinkingLevel,
            signal: controller.signal,
          },
          {
            onTextDelta: delta => {
              accumulated += delta;
              setMessages(prev =>
                prev.map(m =>
                  m.id === assistantMsgId
                    ? { ...m, content: accumulated, toolCalls: [...invokedTools] }
                    : m
                )
              );
            },
            onToolCall: name => {
              if (!invokedTools.includes(name)) invokedTools.push(name);
              setRunningTools(prev => (prev.includes(name) ? prev : [...prev, name]));
              setMessages(prev =>
                prev.map(m =>
                  m.id === assistantMsgId ? { ...m, toolCalls: [...invokedTools] } : m
                )
              );
            },
            onToolResult: name => {
              setRunningTools(prev => prev.filter(t => t !== name));
            },
            onUiAction: action => {
              onUiActionRef.current?.(action);
            },
            onError: errMsg => {
              accumulated = accumulated
                ? `${accumulated}\n\n[请求中断: ${errMsg}]`
                : `请求失败: ${errMsg}`;
              setMessages(prev =>
                prev.map(m => (m.id === assistantMsgId ? { ...m, content: accumulated } : m))
              );
            },
          }
        );

        const refreshedSessions = await listPaperSessions(paperId);
        setSessions(refreshedSessions);
      } catch (err) {
        if (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError') {
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        setMessages(prev =>
          prev.map(m =>
            m.id === assistantMsgId ? { ...m, content: `对话请求出错: ${msg}` } : m
          )
        );
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsStreaming(false);
          setRunningTools([]);
        }
      }
    },
    [paperId, isStreaming, inputValue, activeSessionId, provider, model, thinkingLevel]
  );

  return {
    sessions,
    activeSessionId,
    messages,
    inputValue,
    setInputValue,
    isStreaming,
    runningTools,
    selectSession,
    startNewSession,
    removeSession,
    sendMessage,
    reloadSessions,
  };
}
