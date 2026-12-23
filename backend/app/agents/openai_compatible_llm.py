"""轻量级 OpenAI 兼容协议 (Agnes 等) 的 Google ADK BaseLlm 适配器（支持流式输出、函数工具调用与思考深度）。"""

from __future__ import annotations

import base64
import json
from collections.abc import AsyncGenerator
from typing import Any

from google.adk.models.base_llm import BaseLlm
from google.adk.models.llm_request import LlmRequest
from google.adk.models.llm_response import LlmResponse
from google.genai import types

from app.models import ThinkingLevelType
from app.services.gemini_service import make_pinned_httpx_client


def _schema_to_json_dict(schema: Any) -> dict[str, Any]:
    if schema is None:
        return {"type": "object", "properties": {}}
    if isinstance(schema, dict):
        return schema
    dumped = schema.model_dump(mode="json", exclude_none=True)
    return _normalize_openapi_types(dumped)


def _normalize_openapi_types(obj: Any) -> Any:
    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for k, v in obj.items():
            if k == "type" and isinstance(v, str):
                out[k] = v.lower()
            elif k in {"any_of", "anyOf"} and isinstance(v, list):
                out["anyOf"] = [_normalize_openapi_types(i) for i in v]
            else:
                out[k] = _normalize_openapi_types(v)
        return out
    if isinstance(obj, list):
        return [_normalize_openapi_types(i) for i in obj]
    return obj


class OpenAICompatibleLlm(BaseLlm):
    """无需引入重型第三方包装库，直接让 ADK Agent 驱动 Agnes 等 OpenAI 兼容服务。"""

    base_url: str
    api_key: str
    thinking_level: ThinkingLevelType = "auto"

    @property
    def capabilities(self) -> Any:
        from google.adk.models._capabilities import LlmCapabilities

        return LlmCapabilities(output_schema_and_tools=False)

    def _convert_messages(self, llm_request: LlmRequest) -> list[dict[str, Any]]:
        messages: list[dict[str, Any]] = []
        sys_inst = llm_request.config.system_instruction if llm_request.config else None
        if isinstance(sys_inst, str) and sys_inst.strip():
            messages.append({"role": "system", "content": sys_inst.strip()})

        for content in llm_request.contents or []:
            role = content.role or "user"
            parts = content.parts or []

            # 1. 工具返回结果 -> role: "tool"
            fn_responses = [p.function_response for p in parts if p.function_response is not None]
            if fn_responses:
                for fr in fn_responses:
                    call_id = fr.id or fr.name or "call_0"
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": json.dumps(fr.response or {}, ensure_ascii=False),
                        }
                    )
                continue

            # 2. 模型发起工具调用 -> role: "assistant", tool_calls: [...]
            fn_calls = [p.function_call for p in parts if p.function_call is not None]
            if role == "model" and fn_calls:
                text_pieces = [p.text for p in parts if p.text and not getattr(p, "thought", False)]
                tool_calls_payload = []
                for idx, fc in enumerate(fn_calls):
                    cid = fc.id or f"call_{fc.name}_{idx}"
                    tool_calls_payload.append(
                        {
                            "id": cid,
                            "type": "function",
                            "function": {
                                "name": fc.name or "",
                                "arguments": json.dumps(fc.args or {}, ensure_ascii=False),
                            },
                        }
                    )
                messages.append(
                    {
                        "role": "assistant",
                        "content": "\n".join(text_pieces) if text_pieces else None,
                        "tool_calls": tool_calls_payload,
                    }
                )
                continue

            # 3. 普通文本或多模态图片消息
            openai_role = "assistant" if role == "model" else "user"
            content_items: list[dict[str, Any]] = []
            for p in parts:
                if getattr(p, "thought", False):
                    continue
                if p.text:
                    content_items.append({"type": "text", "text": p.text})
                elif p.inline_data and p.inline_data.data:
                    raw_bytes = (
                        p.inline_data.data
                        if isinstance(p.inline_data.data, (bytes, bytearray))
                        else base64.b64decode(p.inline_data.data)
                    )
                    b64 = base64.b64encode(bytes(raw_bytes)).decode("ascii")
                    mime = p.inline_data.mime_type or "image/jpeg"
                    content_items.append(
                        {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}}
                    )

            if not content_items:
                continue
            if len(content_items) == 1 and content_items[0]["type"] == "text":
                messages.append({"role": openai_role, "content": content_items[0]["text"]})
            else:
                messages.append({"role": openai_role, "content": content_items})

        return messages

    def _convert_tools(self, llm_request: LlmRequest) -> list[dict[str, Any]]:
        if not llm_request.config or not llm_request.config.tools:
            return []
        openai_tools: list[dict[str, Any]] = []
        for tool in llm_request.config.tools:
            if not isinstance(tool, types.Tool) or not tool.function_declarations:
                continue
            for decl in tool.function_declarations:
                if not decl.name:
                    continue
                params = _schema_to_json_dict(decl.parameters or decl.parameters_json_schema)
                openai_tools.append(
                    {
                        "type": "function",
                        "function": {
                            "name": decl.name,
                            "description": decl.description or "",
                            "parameters": params,
                        },
                    }
                )
        return openai_tools

    async def generate_content_async(
        self,
        llm_request: LlmRequest,
        stream: bool = False,
    ) -> AsyncGenerator[LlmResponse, None]:
        self._maybe_append_user_content(llm_request)
        messages = self._convert_messages(llm_request)
        tools = self._convert_tools(llm_request)

        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": stream,
        }
        if tools:
            payload["tools"] = tools
        if self.thinking_level in {"low", "medium", "high"}:
            payload["reasoning_effort"] = self.thinking_level

        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

        async with make_pinned_httpx_client(timeout=90.0) as client:
            if not stream:
                resp = await client.post(
                    f"{self.base_url}/chat/completions",
                    headers=headers,
                    json=payload,
                )
                if resp.status_code == 400 and "reasoning_effort" in payload:
                    payload.pop("reasoning_effort", None)
                    resp = await client.post(
                        f"{self.base_url}/chat/completions",
                        headers=headers,
                        json=payload,
                    )
                resp.raise_for_status()
                msg = ((resp.json().get("choices") or [{}])[0].get("message")) or {}
                parts = self._parse_non_stream_message(msg)
                yield LlmResponse(
                    content=types.Content(role="model", parts=parts),
                    partial=False,
                )
                return

            full_text: list[str] = []
            tool_accum: dict[int, dict[str, str]] = {}

            for attempt in range(2):
                async with client.stream(
                    "POST",
                    f"{self.base_url}/chat/completions",
                    headers=headers,
                    json=payload,
                ) as resp:
                    if resp.status_code == 400 and attempt == 0 and "reasoning_effort" in payload:
                        payload.pop("reasoning_effort", None)
                        continue
                    resp.raise_for_status()
                    async for line in resp.aiter_lines():
                        stripped = line.strip()
                        if not stripped.startswith("data:"):
                            continue
                        raw_data = stripped[5:].strip()
                        if not raw_data or raw_data == "[DONE]":
                            continue
                        try:
                            chunk = json.loads(raw_data)
                        except json.JSONDecodeError:
                            continue
                        choices = chunk.get("choices") or []
                        if not choices:
                            continue
                        delta = choices[0].get("delta") or {}

                        txt = delta.get("content")
                        if isinstance(txt, str) and txt:
                            full_text.append(txt)
                            yield LlmResponse(
                                content=types.Content(
                                    role="model",
                                    parts=[types.Part.from_text(text=txt)],
                                ),
                                partial=True,
                            )

                        for tc in delta.get("tool_calls") or []:
                            idx = int(tc.get("index", 0))
                            slot = tool_accum.setdefault(idx, {"id": "", "name": "", "args": ""})
                            if tc.get("id"):
                                slot["id"] = str(tc["id"])
                            fn = tc.get("function") or {}
                            if fn.get("name"):
                                slot["name"] += str(fn["name"])
                            if fn.get("arguments"):
                                slot["args"] += str(fn["arguments"])
                    break

            final_parts: list[types.Part] = []
            if full_text:
                final_parts.append(types.Part.from_text(text="".join(full_text)))
            for idx in sorted(tool_accum):
                slot = tool_accum[idx]
                if not slot["name"]:
                    continue
                try:
                    parsed_args = json.loads(slot["args"]) if slot["args"].strip() else {}
                except json.JSONDecodeError:
                    parsed_args = {}
                fc_part = types.Part.from_function_call(name=slot["name"], args=parsed_args)
                if fc_part.function_call and slot["id"]:
                    fc_part.function_call.id = slot["id"]
                final_parts.append(fc_part)

            if not final_parts:
                final_parts.append(types.Part.from_text(text=""))

            yield LlmResponse(
                content=types.Content(role="model", parts=final_parts),
                partial=False,
            )

    @staticmethod
    def _parse_non_stream_message(msg: dict[str, Any]) -> list[types.Part]:
        parts: list[types.Part] = []
        txt = msg.get("content")
        if isinstance(txt, str) and txt:
            parts.append(types.Part.from_text(text=txt))
        for tc in msg.get("tool_calls") or []:
            fn = tc.get("function") or {}
            name = str(fn.get("name") or "")
            if not name:
                continue
            try:
                args = json.loads(fn.get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            fc_part = types.Part.from_function_call(name=name, args=args)
            if fc_part.function_call and tc.get("id"):
                fc_part.function_call.id = str(tc["id"])
            parts.append(fc_part)
        return parts or [types.Part.from_text(text="")]
