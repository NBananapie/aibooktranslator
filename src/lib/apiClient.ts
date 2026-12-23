/**
 * 后端 API 客户端（书架、多通道模型目录、账号密钥配置、流式翻译、共读 SSE 与实时语音 WebSocket）。
 */

import {
  CachedPaperRecord,
  ClipItem,
  DocCategory,
  LlmProviderType,
  ReadingStatus,
  ThinkingLevelType,
  TocItem,
} from './db';

export interface UserProfile {
  email: string;
  userId: string;
  quotaReady: boolean;
  quotaMode: 'gcp-enterprise' | 'ai-studio-key';
  models: {
    fast: string;
    deep: string;
    live: string;
  };
  defaultVoice: string;
}

export interface UserLlmSettings {
  provider: LlmProviderType;
  gcpModel: string;
  hasAistudioKey: boolean;
  aistudioKeyHint: string;
  aistudioModel: string;
  hasAgnesKey: boolean;
  agnesKeyHint: string;
  agnesBaseUrl: string;
  agnesModel: string;
  thinkingLevel: ThinkingLevelType;
  liveVoice: string;
  customPrompt: string;
}

export interface UserLlmSettingsPatch {
  provider?: LlmProviderType;
  gcpModel?: string;
  aistudioApiKey?: string;
  clearAistudioKey?: boolean;
  aistudioModel?: string;
  agnesApiKey?: string;
  clearAgnesKey?: boolean;
  agnesBaseUrl?: string;
  agnesModel?: string;
  thinkingLevel?: ThinkingLevelType;
  liveVoice?: string;
  customPrompt?: string;
}

export interface ModelOptionItem {
  id: string;
  label: string;
  supportsThinking: boolean;
  badge: string;
}

export interface ModelCatalogResponse {
  provider: LlmProviderType;
  models: ModelOptionItem[];
  source: 'live' | 'preset';
  error: string;
}

export interface PaperDto {
  id: string;
  fingerprint: string;
  title: string;
  filename: string;
  docCategory?: DocCategory;
  authors: string[];
  abstract: string;
  sourceUrl: string;
  tags: string[];
  readingStatus: ReadingStatus;
  totalPages: number;
  lastReadPage: number;
  lastReadTime: number;
  toc: TocItem[];
  glossary: Record<string, string>;
  translatedPageCount: number;
  clipCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface PageDto {
  pageNumber: number;
  sourceText: string;
  translationMarkdown: string;
  ocrMarkdown: string;
  hasFigures: boolean;
  modelUsed: string;
  updatedAt: number;
}

export interface SessionSummary {
  id: string;
  paperId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
}

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolCalls: string[];
  modality: 'text' | 'voice';
  createdAt: number;
}

export interface SessionDetail extends SessionSummary {
  messages: ChatMessageView[];
}

export interface PaperSyncResponse {
  paper: PaperDto;
  pages: PageDto[];
  clips: ClipItem[];
  sessions: SessionSummary[];
  serverTime: number;
}

export type UiAction =
  | { type: 'navigate_page'; pageNumber: number; highlightText?: string }
  | { type: 'clip_saved'; clip: ClipItem };

async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { detail?: string; error?: string };
    return data.detail || data.error || `${fallback} (HTTP ${res.status})`;
  } catch {
    const txt = await res.text().catch(() => '');
    return txt.trim() || `${fallback} (HTTP ${res.status})`;
  }
}

export function mergeDtoIntoCachedPaper(
  dto: PaperDto,
  existing?: CachedPaperRecord
): CachedPaperRecord {
  return {
    ...dto,
    docCategory: dto.docCategory ?? existing?.docCategory ?? 'english_book',
    translations: existing?.translations ?? {},
    ocrPages: existing?.ocrPages ?? {},
    clips: existing?.clips ?? [],
    lastSyncedAt: existing?.lastSyncedAt ?? 0,
  };
}

export async function fetchCurrentUser(): Promise<UserProfile> {
  const res = await fetch('/api/me', { cache: 'no-store' });
  if (!res.ok) throw new Error(await readApiError(res, '获取账号状态失败'));
  return (await res.json()) as UserProfile;
}

export async function fetchLlmSettings(): Promise<UserLlmSettings> {
  const res = await fetch('/api/settings', { cache: 'no-store' });
  if (!res.ok) throw new Error(await readApiError(res, '读取模型配置失败'));
  return (await res.json()) as UserLlmSettings;
}

export async function updateLlmSettingsRemote(
  patch: UserLlmSettingsPatch
): Promise<UserLlmSettings> {
  const res = await fetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(await readApiError(res, '保存模型设置失败'));
  return (await res.json()) as UserLlmSettings;
}

export async function fetchModelCatalog(
  provider: LlmProviderType,
  refresh = false
): Promise<ModelCatalogResponse> {
  const qs = new URLSearchParams({ provider });
  if (refresh) qs.set('refresh', 'true');
  const res = await fetch(`/api/models?${qs.toString()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(await readApiError(res, '拉取模型列表失败'));
  return (await res.json()) as ModelCatalogResponse;
}

export async function fetchPapers(params?: {
  status?: ReadingStatus | 'all';
  tag?: string;
  q?: string;
}): Promise<PaperDto[]> {
  const search = new URLSearchParams();
  if (params?.status && params.status !== 'all') search.set('status', params.status);
  if (params?.tag) search.set('tag', params.tag);
  if (params?.q?.trim()) search.set('q', params.q.trim());
  const qs = search.toString();
  const res = await fetch(`/api/papers${qs ? `?${qs}` : ''}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(await readApiError(res, '读取书架失败'));
  return (await res.json()) as PaperDto[];
}

export async function uploadPaperPdf(file: File, tags: string[] = []): Promise<PaperDto> {
  const form = new FormData();
  form.append('file', file);
  form.append('tags_json', JSON.stringify(tags));
  const res = await fetch('/api/papers/upload', {
    method: 'POST',
    body: form,
  });
  if (!res.ok) throw new Error(await readApiError(res, '上传 PDF 失败'));
  return (await res.json()) as PaperDto;
}

export async function importPaperByUrlOrArxiv(
  urlOrArxiv: string,
  tags: string[] = []
): Promise<PaperDto> {
  const res = await fetch('/api/papers/import-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ urlOrArxiv: urlOrArxiv.trim(), tags }),
  });
  if (!res.ok) throw new Error(await readApiError(res, '链接导入失败'));
  return (await res.json()) as PaperDto;
}

export async function patchPaperMeta(
  paperId: string,
  patch: {
    title?: string;
    filename?: string;
    docCategory?: DocCategory;
    tags?: string[];
    readingStatus?: ReadingStatus;
    lastReadPage?: number;
    glossary?: Record<string, string>;
  }
): Promise<PaperDto> {
  const res = await fetch(`/api/papers/${encodeURIComponent(paperId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(await readApiError(res, '更新信息失败'));
  return (await res.json()) as PaperDto;
}

export async function deletePaperRemote(paperId: string): Promise<void> {
  const res = await fetch(`/api/papers/${encodeURIComponent(paperId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(await readApiError(res, '删除失败'));
}

export async function fetchPaperPdfBuffer(paperId: string): Promise<ArrayBuffer> {
  const res = await fetch(`/api/papers/${encodeURIComponent(paperId)}/pdf`);
  if (!res.ok) throw new Error(await readApiError(res, '下载 PDF 失败'));
  return res.arrayBuffer();
}

export async function syncPaperRemote(
  paperId: string,
  since = 0
): Promise<PaperSyncResponse> {
  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/sync?since=${Math.max(0, since)}`,
    { cache: 'no-store' }
  );
  if (!res.ok) throw new Error(await readApiError(res, '同步阅读状态失败'));
  return (await res.json()) as PaperSyncResponse;
}

export async function createPaperClip(
  paperId: string,
  payload: { id?: string; pageNumber: number; text: string; sourceText?: string; note?: string }
): Promise<ClipItem> {
  const res = await fetch(`/api/papers/${encodeURIComponent(paperId)}/clips`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await readApiError(res, '保存书摘失败'));
  return (await res.json()) as ClipItem;
}

export async function patchPaperClip(
  paperId: string,
  clipId: string,
  patch: { note?: string; text?: string }
): Promise<ClipItem> {
  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/clips/${encodeURIComponent(clipId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(patch),
    }
  );
  if (!res.ok) throw new Error(await readApiError(res, '更新批注失败'));
  return (await res.json()) as ClipItem;
}

export async function deletePaperClipRemote(paperId: string, clipId: string): Promise<void> {
  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/clips/${encodeURIComponent(clipId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) throw new Error(await readApiError(res, '删除书摘失败'));
}

export async function streamPageTranslation(params: {
  paperId: string;
  pageNumber: number;
  sourceText: string;
  previousPageTail?: string;
  customPrompt?: string;
  provider?: LlmProviderType;
  model?: string;
  thinkingLevel?: ThinkingLevelType;
  force?: boolean;
  signal?: AbortSignal;
  onProgress?: (accumulated: string) => void;
}): Promise<string> {
  const {
    paperId,
    pageNumber,
    sourceText,
    previousPageTail = '',
    customPrompt = '',
    provider,
    model,
    thinkingLevel,
    force = false,
    signal,
    onProgress,
  } = params;

  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/pages/${pageNumber}/translate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        sourceText,
        previousPageTail,
        customPrompt,
        provider,
        model,
        thinkingLevel,
        force,
      }),
      signal,
    }
  );
  if (!res.ok || !res.body) {
    throw new Error(await readApiError(res, '翻译请求失败'));
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let full = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      full += decoder.decode(value, { stream: true });
      onProgress?.(full);
    }
  }
  full += decoder.decode();
  onProgress?.(full);
  return full;
}

export async function runVisionOcrOnPage(params: {
  paperId: string;
  pageNumber: number;
  imageBase64?: string;
  provider?: LlmProviderType;
  model?: string;
  thinkingLevel?: ThinkingLevelType;
  translateAfter?: boolean;
}): Promise<PageDto> {
  const {
    paperId,
    pageNumber,
    imageBase64,
    provider,
    model,
    thinkingLevel,
    translateAfter = false,
  } = params;
  const res = await fetch(`/api/papers/${encodeURIComponent(paperId)}/pages/${pageNumber}/ocr`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      imageBase64,
      provider,
      model,
      thinkingLevel,
      translateAfter,
    }),
  });
  if (!res.ok) throw new Error(await readApiError(res, '版面识别失败'));
  return (await res.json()) as PageDto;
}

export async function listPaperSessions(paperId: string): Promise<SessionSummary[]> {
  const res = await fetch(`/api/papers/${encodeURIComponent(paperId)}/sessions`, {
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(await readApiError(res, '获取对话列表失败'));
  return (await res.json()) as SessionSummary[];
}

export async function createPaperSession(
  paperId: string,
  title = '新对话'
): Promise<SessionSummary> {
  const res = await fetch(`/api/papers/${encodeURIComponent(paperId)}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ title }),
  });
  if (!res.ok) throw new Error(await readApiError(res, '新建对话失败'));
  return (await res.json()) as SessionSummary;
}

export async function fetchSessionDetail(
  paperId: string,
  sessionId: string
): Promise<SessionDetail> {
  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/sessions/${encodeURIComponent(sessionId)}`,
    { cache: 'no-store' }
  );
  if (!res.ok) throw new Error(await readApiError(res, '读取对话记录失败'));
  return (await res.json()) as SessionDetail;
}

export async function deletePaperSession(paperId: string, sessionId: string): Promise<void> {
  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) throw new Error(await readApiError(res, '删除对话失败'));
}

export interface StreamAdkChatHandlers {
  onTextDelta?: (delta: string) => void;
  onToolCall?: (toolName: string) => void;
  onToolResult?: (toolName: string) => void;
  onUiAction?: (action: UiAction) => void;
  onError?: (message: string) => void;
}

export function parseSseLines(
  chunkBuffer: string,
  onPayload: (parsed: Record<string, unknown>) => void
): string {
  const frames = chunkBuffer.split('\n\n');
  const remainder = frames.pop() ?? '';
  for (const frame of frames) {
    for (const line of frame.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr) continue;
      try {
        const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
        onPayload(parsed);
      } catch {
        // 忽略异常帧
      }
    }
  }
  return remainder;
}

export async function streamAdkChat(
  params: {
    paperId: string;
    sessionId: string;
    message: string;
    contextPages: number[];
    selectedText?: string;
    selectedPage?: number;
    pageImageBase64?: string;
    provider?: LlmProviderType;
    model?: string;
    thinkingLevel?: ThinkingLevelType;
    signal?: AbortSignal;
  },
  handlers: StreamAdkChatHandlers
): Promise<void> {
  const {
    paperId,
    sessionId,
    message,
    contextPages,
    selectedText = '',
    selectedPage,
    pageImageBase64,
    provider,
    model,
    thinkingLevel,
    signal,
  } = params;

  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/sessions/${encodeURIComponent(sessionId)}/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        message,
        contextPages,
        selectedText,
        selectedPage,
        pageImageBase64,
        provider,
        model,
        thinkingLevel,
      }),
      signal,
    }
  );

  if (!res.ok || !res.body) {
    throw new Error(await readApiError(res, '对话请求失败'));
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchFrame = (payload: Record<string, unknown>) => {
    const type = payload.type;
    if (type === 'text_delta' && typeof payload.delta === 'string') {
      handlers.onTextDelta?.(payload.delta);
    } else if (type === 'tool_call' && typeof payload.name === 'string') {
      handlers.onToolCall?.(payload.name);
    } else if (type === 'tool_result' && typeof payload.name === 'string') {
      handlers.onToolResult?.(payload.name);
    } else if (type === 'ui_action' && payload.action && typeof payload.action === 'object') {
      handlers.onUiAction?.(payload.action as UiAction);
    } else if (type === 'error' && typeof payload.message === 'string') {
      handlers.onError?.(payload.message);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      buffer += decoder.decode(value, { stream: true });
      buffer = parseSseLines(buffer, dispatchFrame);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    parseSseLines(`${buffer}\n\n`, dispatchFrame);
  }
}

export function buildLiveWebSocketUrl(params: {
  paperId: string;
  sessionId?: string;
  voice?: string;
}): string {
  const qs = new URLSearchParams({ paperId: params.paperId });
  if (params.sessionId) qs.set('sessionId', params.sessionId);
  if (params.voice) qs.set('voice', params.voice);

  if (typeof window === 'undefined') {
    return `ws://127.0.0.1:8000/api/live/ws?${qs.toString()}`;
  }
  const isLocalNextDev =
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
    window.location.port === '3000';
  if (isLocalNextDev) {
    return `ws://127.0.0.1:8000/api/live/ws?${qs.toString()}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/live/ws?${qs.toString()}`;
}
