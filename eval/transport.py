"""HTTP clients. The generation clients accept no golden data."""

from __future__ import annotations

import json
import time
from dataclasses import dataclass
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen


class CallFailure(Exception):
    def __init__(self, kind: str, detail: str, status: int | None = None, retry_after: float | None = None):
        super().__init__(detail)
        self.kind = kind
        self.detail = detail
        self.status = status
        self.retry_after = retry_after

    def evidence(self) -> dict:
        return {"kind": self.kind, "detail": self.detail, "http_status": self.status}


def read_completion_stream(response) -> dict:
    content = []
    fields = {}
    finish_reason = None
    for raw in response:
        line = raw.decode().rstrip("\r\n")
        if not line.startswith("data:"):
            continue
        data = line[5:].lstrip()
        if data == "[DONE]":
            break
        if not data:
            continue
        packet = json.loads(data)
        if not isinstance(packet, dict):
            raise ValueError("Invalid completion stream packet")
        if packet.get("error"):
            raise CallFailure("provider_stream_error", "模型供应方返回了流式错误")
        for key in ("id", "model", "usage"):
            if packet.get(key) is not None:
                fields[key] = packet[key]
        for choice in packet.get("choices") or []:
            if choice.get("index", 0) != 0:
                continue
            part = choice.get("delta", {}).get("content")
            if isinstance(part, str):
                content.append(part)
            if choice.get("finish_reason") is not None:
                finish_reason = choice["finish_reason"]
    if not finish_reason:
        raise CallFailure("incomplete_completion_stream", "流结束前未收到 finish_reason")
    return {**fields, "choices": [{"message": {"content": "".join(content)}, "finish_reason": finish_reason}]}


def post_json(url: str, payload: dict | None, timeout: float, api_key: str | None = None) -> dict:
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if api_key:
        headers["Authorization"] = "Bearer " + api_key
    body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
    request = Request(url, body, headers, method="POST" if body is not None else "GET")
    try:
        with urlopen(request, timeout=timeout) as response:
            if response.headers.get_content_type() == "text/event-stream" and payload and payload.get("stream"):
                result = read_completion_stream(response)
            else:
                result = json.load(response)
    except HTTPError as failure:
        # Provider error bodies may include credentials or replay sensitive request text.
        value = failure.headers.get("Retry-After", "")
        retry_after = float(value) if value.isdecimal() else None
        raise CallFailure("http_error", f"HTTP {failure.code}", failure.code, retry_after) from None
    except (TimeoutError, URLError, OSError) as failure:
        raise CallFailure("transport_error", type(failure).__name__) from None
    except (UnicodeError, ValueError) as failure:
        raise CallFailure("invalid_json", type(failure).__name__) from None
    if not isinstance(result, dict):
        raise CallFailure("invalid_response", "HTTP JSON 响应须为对象")
    return result


def post_completion(url: str, payload: dict, timeout: float, key: str | None) -> tuple[dict, int]:
    for attempt in range(1, 4):
        try:
            result = post_json(url, payload, timeout, key)
            if not isinstance(result.get("choices"), list) or not result["choices"]:
                raise CallFailure("provider_empty_choices", "模型供应方未返回有效 choices")
            return result, attempt
        except CallFailure as error:
            retryable = error.status in {408, 429, 502, 503, 504} or error.kind in {
                "transport_error", "provider_empty_choices", "provider_stream_error", "incomplete_completion_stream",
            }
            if attempt == 3 or not retryable:
                raise
            time.sleep(min(error.retry_after or 2 ** attempt, 20))
    raise AssertionError("completion retries exhausted")


@dataclass
class ModelClient:
    base_url: str
    model: str
    key: str | None
    timeout: float
    temperature: float
    max_tokens: int
    stream: bool = False

    @property
    def info(self) -> dict:
        address = urlsplit(self.base_url)
        return {
            "model": self.model,
            "endpoint_host": address.hostname,
            "endpoint_port": address.port,
            "endpoint_path": address.path,
            "requested_temperature": self.temperature,
            "requested_max_tokens": self.max_tokens,
        }

    def complete(self, messages: list[dict], *, json_mode: bool = False) -> dict:
        endpoint = self.base_url.rstrip("/")
        if not endpoint.endswith("/chat/completions"):
            endpoint += "/chat/completions"
        payload = {
            "model": self.model, "messages": messages, "temperature": self.temperature,
            "max_tokens": self.max_tokens, "stream": self.stream,
        }
        if json_mode:
            payload["response_format"] = {"type": "json_object"}
        try:
            return self._read_completion(endpoint, payload)
        except CallFailure as error:
            if not self.stream or error.kind not in {
                "empty_completion", "invalid_completion", "incomplete_completion", "provider_empty_choices",
                "provider_stream_error", "incomplete_completion_stream",
            }:
                raise
            completion = self._read_completion(endpoint, {**payload, "stream": False})
            completion["recovered_stream_error"] = error.evidence()
            return completion

    def _read_completion(self, endpoint: str, payload: dict) -> dict:
        response, attempts = post_completion(endpoint, payload, self.timeout, self.key)
        try:
            choice = response["choices"][0]
            finish = choice.get("finish_reason")
        except (TypeError, IndexError, KeyError, AttributeError):
            raise CallFailure("invalid_completion", "模型响应缺少有效 choices[0]") from None
        if finish in {"length", "content_filter", "error", "insufficient_system_resource", "tool_calls"}:
            raise CallFailure("incomplete_completion", f"finish_reason={finish}")
        try:
            completion = choice["message"]["content"]
        except (TypeError, KeyError):
            raise CallFailure("invalid_completion", "模型响应缺少 choices[0].message.content") from None
        if not isinstance(completion, str) or not completion.strip():
            raise CallFailure("empty_completion", "模型未返回可评分的正文")
        return {
            "text": completion,
            "id": response.get("id"),
            "model": response.get("model"),
            "usage": response.get("usage"),
            "finish_reason": finish,
            "attempts": attempts,
            "stream_requested": payload["stream"],
        }

    def answer(self, query: str) -> dict:
        completion = self.complete([{"role": "user", "content": query}])
        return {"answer": completion.pop("text"), "action": None, "citations": [], "trace": None, "provider": completion}


@dataclass
class HarnessClient:
    base_url: str
    timeout: float

    def health(self) -> dict:
        return post_json(self.base_url.rstrip("/") + "/health", None, min(self.timeout, 10))

    def answer(self, query: str, user_role: str, session_id: str) -> dict:
        result = post_json(
            self.base_url.rstrip("/") + "/api/chat",
            {"query": query, "user_role": user_role, "session_id": session_id},
            self.timeout,
        )
        return result

    def apply(self, scenario_id: str) -> dict:
        return post_json(
            self.base_url.rstrip("/") + "/api/feedback/apply", {"scenario_id": scenario_id}, self.timeout
        )

    def rollback(self, version: str) -> dict:
        return post_json(
            self.base_url.rstrip("/") + "/api/feedback/rollback/" + quote(version, safe=""), {}, self.timeout
        )

    def active_updates(self) -> dict:
        return post_json(self.base_url.rstrip("/") + "/api/feedback/status", None, self.timeout)


def elapsed_ms(start: float) -> int:
    return round((time.monotonic() - start) * 1000)
