"""前后端共用的核心领域数据模型（Pydantic v2）。"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

ReadingStatus = Literal["unread", "reading", "archived"]
ModelTier = Literal["fast", "deep"]
LlmProviderType = Literal["gcp", "aistudio", "agnes"]
ThinkingLevelType = Literal["auto", "minimal", "low", "medium", "high"]
DocCategory = Literal["chinese_book", "english_book", "academic_paper"]


class TocItem(BaseModel):
    level: int = Field(ge=1, le=6)
    title: str
    page: int = Field(ge=1)


class PaperRecord(BaseModel):
    id: str
    fingerprint: str
    title: str
    filename: str
    docCategory: DocCategory = "english_book"
    authors: list[str] = Field(default_factory=list)
    abstract: str = ""
    sourceUrl: str = ""
    tags: list[str] = Field(default_factory=list)
    readingStatus: ReadingStatus = "unread"
    totalPages: int = 0
    lastReadPage: int = 1
    lastReadTime: int = 0
    toc: list[TocItem] = Field(default_factory=list)
    glossary: dict[str, str] = Field(default_factory=dict)
    gcsObjectPath: str = ""
    translatedPageCount: int = 0
    clipCount: int = 0
    createdAt: int
    updatedAt: int


class PageRecord(BaseModel):
    pageNumber: int = Field(ge=1)
    sourceText: str = ""
    translationMarkdown: str = ""
    ocrMarkdown: str = ""
    hasFigures: bool = False
    modelUsed: str = ""
    updatedAt: int = 0


class ClipRecord(BaseModel):
    id: str
    pageNumber: int = Field(ge=1)
    text: str
    sourceText: str = ""
    note: str = ""
    createdAt: int
    updatedAt: int
    deletedAt: int | None = None


class ChatMessageView(BaseModel):
    id: str
    role: Literal["user", "assistant"]
    content: str
    toolCalls: list[str] = Field(default_factory=list)
    modality: Literal["text", "voice"] = "text"
    createdAt: int


class SessionSummary(BaseModel):
    id: str
    paperId: str
    title: str
    createdAt: int
    updatedAt: int
    messageCount: int = 0


class SessionDetail(SessionSummary):
    messages: list[ChatMessageView] = Field(default_factory=list)


class UserLlmSettingsStored(BaseModel):
    provider: LlmProviderType = "gcp"
    gcpModel: str = "gemini-helium"
    aistudioApiKey: str = ""
    aistudioModel: str = "gemini-helium"
    agnesApiKey: str = ""
    agnesBaseUrl: str = "https://apihub.agnes-ai.com/v1"
    agnesModel: str = "agnes-3.0-flash"
    thinkingLevel: ThinkingLevelType = "auto"
    liveVoice: str = "Fola"
    customPrompt: str = ""


class UserLlmSettingsPublic(BaseModel):
    provider: LlmProviderType = "gcp"
    gcpModel: str = "gemini-helium"
    hasAistudioKey: bool = False
    aistudioKeyHint: str = ""
    aistudioModel: str = "gemini-helium"
    hasAgnesKey: bool = False
    agnesKeyHint: str = ""
    agnesBaseUrl: str = "https://apihub.agnes-ai.com/v1"
    agnesModel: str = "agnes-3.0-flash"
    thinkingLevel: ThinkingLevelType = "auto"
    liveVoice: str = "Fola"
    customPrompt: str = ""


class UserLlmSettingsUpdate(BaseModel):
    provider: LlmProviderType | None = None
    gcpModel: str | None = Field(default=None, max_length=160)
    aistudioApiKey: str | None = Field(default=None, max_length=512)
    clearAistudioKey: bool = False
    aistudioModel: str | None = Field(default=None, max_length=160)
    agnesApiKey: str | None = Field(default=None, max_length=512)
    clearAgnesKey: bool = False
    agnesBaseUrl: str | None = Field(default=None, max_length=512)
    agnesModel: str | None = Field(default=None, max_length=160)
    thinkingLevel: ThinkingLevelType | None = None
    liveVoice: str | None = Field(default=None, max_length=60)
    customPrompt: str | None = Field(default=None, max_length=8000)


class ModelOptionItem(BaseModel):
    id: str
    label: str
    supportsThinking: bool = True
    badge: str = ""


class ModelCatalogResponse(BaseModel):
    provider: LlmProviderType
    models: list[ModelOptionItem]
    source: Literal["live", "preset"]
    error: str = ""


class PaperPatchRequest(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    filename: str | None = Field(default=None, max_length=300)
    docCategory: DocCategory | None = None
    tags: list[str] | None = None
    readingStatus: ReadingStatus | None = None
    lastReadPage: int | None = Field(default=None, ge=1)
    glossary: dict[str, str] | None = None


class ImportUrlRequest(BaseModel):
    urlOrArxiv: str = Field(min_length=3, max_length=2048)
    tags: list[str] = Field(default_factory=list)


class ClipUpsertRequest(BaseModel):
    id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,80}$")
    pageNumber: int = Field(ge=1)
    text: str = Field(min_length=1, max_length=10000)
    sourceText: str = Field(default="", max_length=5000)
    note: str = Field(default="", max_length=10000)


class ClipPatchRequest(BaseModel):
    note: str | None = Field(default=None, max_length=10000)
    text: str | None = Field(default=None, min_length=1, max_length=10000)


class TranslatePageRequest(BaseModel):
    sourceText: str = Field(default="", max_length=60000)
    previousPageTail: str = Field(default="", max_length=2000)
    targetLanguage: str = Field(default="中文", max_length=40)
    customPrompt: str = Field(default="", max_length=8000)
    provider: LlmProviderType | None = None
    model: str | None = Field(default=None, max_length=160)
    thinkingLevel: ThinkingLevelType | None = None
    modelTier: ModelTier = "fast"
    force: bool = False


class OcrPageRequest(BaseModel):
    imageBase64: str | None = Field(default=None, max_length=25_000_000)
    provider: LlmProviderType | None = None
    model: str | None = Field(default=None, max_length=160)
    thinkingLevel: ThinkingLevelType | None = None
    modelTier: ModelTier = "fast"
    translateAfter: bool = False


class CreateSessionRequest(BaseModel):
    title: str = Field(default="新对话", max_length=120)


class AgentChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=16000)
    contextPages: list[int] = Field(default_factory=list)
    selectedText: str = Field(default="", max_length=6000)
    selectedPage: int | None = None
    pageImageBase64: str | None = Field(default=None, max_length=12_000_000)
    provider: LlmProviderType | None = None
    model: str | None = Field(default=None, max_length=160)
    thinkingLevel: ThinkingLevelType | None = None
    modelTier: ModelTier = "fast"


class PaperSyncResponse(BaseModel):
    paper: PaperRecord
    pages: list[PageRecord]
    clips: list[ClipRecord]
    sessions: list[SessionSummary]
    serverTime: int
