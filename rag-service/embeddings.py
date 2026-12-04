"""Local deterministic embeddings and opt-in Qwen embeddings for public sources."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from functools import lru_cache
from hashlib import blake2b
import math
import os
import re
import sqlite3
import struct
import time
import unicodedata

import httpx
import jieba


LOCAL_DIMENSIONS = 512
REMOTE_DIMENSIONS = 1024
VECTOR_BYTES = struct.Struct(f"<{REMOTE_DIMENSIONS}f")
VOCABULARY = (
    "巨量千川", "巨量本地推", "巨量广告", "巨量营销", "巨量星图", "全域投放", "全域推商品", "全域推直播",
    "千川", "本地推", "成本保障", "数据回传", "全域放量", "消返红包", "立减红包", "补偿赠款", "免单赠款",
    "赔付兜底", "特批白名单", "阶梯返点", "消耗档位", "代理商", "框架协议", "技术服务费", "年度消耗",
    "服务积分", "撞审", "极速智投", "以考代罚", "手动出价", "自动出价", "年框", "保障周期", "统计周期",
    "申诉有效期", "修改次数", "转化门槛", "近30天消耗", "跨端连带", "快审", "小店随心推", "抖音来客",
    "投推一致", "投推不一致", "飞鱼线索", "号码保护", "违规处置", "赔付门槛", "调价红线", "内部调价",
    "异常拒赔", "复核工单", "自然日", "数据回流", "结算周期", "出价系数", "带货口碑分", "目标ROI",
    "净成交ROI", "整体支付ROI", "28天有效期", "赔付到账", "拒赔", "目标值", "批量违规", "活动时间",
)
STOPWORDS = frozenset("的 了 和 是 为 在 有 吗 么 哪 一 与 对 及 将 是否 有没有 什么 哪些 多少 如何 怎样 怎么 为什么 请问 问 一下 现在 目前 我们 按 需要 如 是否 您 其 该 等 并 从 一个 可以 能否 规则 政策 细则 业务 用户".split())
CJK = re.compile(r"[\u3400-\u9fff]+")
CONTENT = re.compile(r"[a-z0-9]+|[\u3400-\u9fff]+")
URL = re.compile(r"https?://\S+")


jieba.setLogLevel(30)
jieba.initialize()
for word in VOCABULARY:
    jieba.add_word(word, freq=100000)


def normalize(text):
    return unicodedata.normalize("NFKC", text).lower()


@lru_cache(maxsize=8192)
def tokens(text):
    clean = URL.sub(" ", normalize(text))
    return tuple(
        token
        for token in jieba.cut(clean, HMM=False)
        if CONTENT.fullmatch(token) and token not in STOPWORDS and (len(token) > 1 or token.isascii())
    )


@lru_cache(maxsize=8192)
def local_vector(text):
    clean = URL.sub(" ", normalize(text))
    weights = Counter(tokens(clean))
    for phrase in CJK.findall(clean):
        for index in range(len(phrase) - 1):
            weights[phrase[index : index + 2]] += 0.4
    vector = [0.0] * LOCAL_DIMENSIONS
    for term, frequency in weights.items():
        index, sign = hashed_coordinate(term)
        vector[index] += math.log1p(frequency) * sign
    return vector


@lru_cache(maxsize=32768)
def hashed_coordinate(term):
    number = int.from_bytes(blake2b(term.encode(), digest_size=4).digest(), "little")
    return number % LOCAL_DIMENSIONS, 1 if number & LOCAL_DIMENSIONS else -1


def provider_error(error):
    if isinstance(error, httpx.HTTPStatusError):
        return f"HTTP {error.response.status_code}"
    return type(error).__name__


class Embeddings:
    def __init__(self, cache_path):
        provider = os.getenv("RAG_EMBEDDING_PROVIDER", "local")
        if provider not in {"local", "dashscope"}:
            raise ValueError("RAG_EMBEDDING_PROVIDER must be local or dashscope")
        self.remote = provider == "dashscope"
        self.model = os.getenv("RAG_DASHSCOPE_MODEL", "text-embedding-v4")
        self.url = os.getenv("RAG_DASHSCOPE_BASE_URL", "https://dashscope.aliyuncs.com/compatible-mode/v1").rstrip("/")
        self.api_key = os.getenv("DASHSCOPE_API_KEY")
        self.cache_path = cache_path
        self.client = None
        self.timeout = float(os.getenv("RAG_EMBEDDING_TIMEOUT_SECONDS", "35"))
        if self.remote and not self.api_key:
            raise ValueError("DASHSCOPE_API_KEY is required when RAG_EMBEDDING_PROVIDER=dashscope")
        if self.remote:
            self.client = httpx.Client(timeout=self.timeout)
            with closing(sqlite3.connect(self.cache_path)) as cache, cache:
                cache.execute("CREATE TABLE IF NOT EXISTS embeddings (key TEXT PRIMARY KEY, vector BLOB NOT NULL)")

    def close(self):
        if self.client:
            self.client.close()

    @property
    def signature(self):
        return f"dashscope:{self.url}:{self.model}" if self.remote else "local"

    def remote_vectors(self, texts, *, cache_documents=False):
        batches = [[text[:6000] for text in texts[offset : offset + 10]] for offset in range(0, len(texts), 10)]
        if cache_documents:
            with ThreadPoolExecutor(max_workers=3) as executor:
                return [vector for batch in executor.map(self.cached_batch, batches) for vector in batch]
        return [vector for batch in batches for vector in self.fetch_embeddings(batch, retries=0)]

    def cached_batch(self, batch):
        keys = [blake2b(f"{self.signature}\0{text}".encode(), digest_size=32).hexdigest() for text in batch]
        with closing(sqlite3.connect(self.cache_path)) as cache, cache:
            marks = ",".join("?" for _ in keys)
            cached = {
                key: VECTOR_BYTES.unpack(vector) for key, vector in cache.execute(
                    f"SELECT key, vector FROM embeddings WHERE key IN ({marks})", keys,
                )
            }
            missing = {key: text for key, text in zip(keys, batch) if key not in cached}
            if missing:
                fetched = dict(zip(missing, self.fetch_embeddings(list(missing.values()), retries=2)))
                cache.executemany(
                    "INSERT OR REPLACE INTO embeddings VALUES (?, ?)",
                    ((key, VECTOR_BYTES.pack(*vector)) for key, vector in fetched.items()),
                )
                cached.update(fetched)
            return [list(cached[key]) for key in keys]

    def fetch_embeddings(self, batch, retries):
        for attempt in range(retries + 1):
            try:
                response = self.client.post(
                    self.url + "/embeddings",
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    json={"model": self.model, "input": batch, "dimensions": REMOTE_DIMENSIONS},
                    timeout=min(self.timeout, 6) if retries == 0 else self.timeout,
                )
                response.raise_for_status()
            except (httpx.RequestError, httpx.HTTPStatusError) as error:
                if attempt == retries or (isinstance(error, httpx.HTTPStatusError) and error.response.status_code < 500 and error.response.status_code != 429):
                    raise
                time.sleep(0.4 * (2 ** attempt))
            else:
                break
        data = sorted(response.json()["data"], key=lambda item: item["index"])
        vectors = [item["embedding"] for item in data]
        if (
            [item["index"] for item in data] != list(range(len(batch)))
            or any(len(vector) != REMOTE_DIMENSIONS or not all(map(math.isfinite, vector)) for vector in vectors)
        ):
            raise ValueError("DashScope returned invalid embedding vectors")
        return vectors


class Reranker:
    def __init__(self):
        provider = os.getenv("RAG_RERANK_PROVIDER", "local")
        if provider not in {"local", "dashscope"}:
            raise ValueError("RAG_RERANK_PROVIDER must be local or dashscope")
        self.remote = provider == "dashscope"
        self.model = os.getenv("RAG_RERANK_MODEL", "qwen3-rerank")
        self.url = os.getenv("RAG_DASHSCOPE_RERANK_URL", "https://dashscope.aliyuncs.com/compatible-api/v1/reranks")
        self.api_key = os.getenv("DASHSCOPE_API_KEY")
        if self.remote and not self.api_key:
            raise ValueError("DASHSCOPE_API_KEY is required when RAG_RERANK_PROVIDER=dashscope")
        self.client = httpx.Client(timeout=8) if self.remote else None

    def close(self):
        if self.client:
            self.client.close()

    def rank(self, query, documents):
        inputs = {"query": query, "documents": [text[:2800] for text in documents]}
        options = {"top_n": len(documents)}
        native = "/services/" in self.url
        if native:
            payload = {"model": self.model, "input": inputs, "parameters": {**options, "return_documents": False}}
        else:
            payload = {"model": self.model, **inputs, **options}
        response = self.client.post(
            self.url, headers={"Authorization": f"Bearer {self.api_key}"}, json=payload,
        )
        response.raise_for_status()
        data = response.json()["output"] if native else response.json()
        scores = {item["index"]: float(item["relevance_score"]) for item in data["results"]}
        if set(scores) != set(range(len(documents))) or not all(map(math.isfinite, scores.values())):
            raise ValueError("DashScope returned invalid reranking scores")
        return scores
