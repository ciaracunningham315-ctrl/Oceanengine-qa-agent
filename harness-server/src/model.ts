import { createAssistantMessageEventStream, streamSimple, type AssistantMessage, type Context, type Model, type SimpleStreamOptions } from "@mariozechner/pi-ai";

const baseUrl = (process.env.DEEPSEEK_BASE_URL ?? process.env.LLM_BASE_URL
  ?? process.env.OPENAI_BASE_URL ?? "https://api.deepseek.com").replace(/\/(?:chat\/completions)?$/, "");
const configuredKey = process.env.DEEPSEEK_API_KEY ?? process.env.LLM_API_KEY ?? process.env.OPENAI_API_KEY;
const loopback = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(new URL(baseUrl).hostname);
const key = configuredKey || (loopback ? "local-model" : undefined);
const provider = /(^|\.)deepseek\.com$/.test(new URL(baseUrl).hostname) ? "deepseek" : "openai_compatible";
const modelId = process.env.DEEPSEEK_MODEL ?? process.env.LLM_MODEL ?? process.env.OPENAI_MODEL ?? "deepseek-chat";

export const model: Model<"openai-completions"> = {
  id: modelId,
  name: modelId,
  api: "openai-completions",
  provider,
  baseUrl,
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32_768,
  maxTokens: 22_000,
  compat: { maxTokensField: "max_tokens" },
};

export const extractiveOnly = process.env.HARNESS_MODEL_MODE === "extractive";
export const modelEnabled = Boolean(key) && !extractiveOnly;
const generationTimeoutMs = positiveTimeout(process.env.HARNESS_MODEL_TIMEOUT_MS, 240_000);
const routingTimeoutMs = positiveTimeout(process.env.HARNESS_ROUTER_TIMEOUT_MS, 15_000);
const generationMaxTokens = positiveTimeout(process.env.HARNESS_MODEL_MAX_TOKENS, model.maxTokens);

function positiveTimeout(input: string | undefined, fallback: number) {
  const value = Number(input);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function requestModel(context: Context, options?: SimpleStreamOptions, routing = false) {
  return streamSimple(model, { ...context, tools: [] }, {
    ...options,
    apiKey: key,
    temperature: 0,
    maxTokens: routing ? 1_200 : Math.min(options?.maxTokens ?? generationMaxTokens, generationMaxTokens),
    timeoutMs: routing ? routingTimeoutMs : generationTimeoutMs,
    maxRetries: 0,
    onPayload(payload) {
      if (routing && provider === "deepseek" && payload && typeof payload === "object") {
        return { ...payload, response_format: { type: "json_object" } };
      }
    },
  });
}

export function assistantText(message: AssistantMessage | undefined) {
  if (!message || ["error", "aborted", "length"].includes(message.stopReason)) return "";
  return message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("").trim();
}

type CompletionStats = {
  finish_reason: AssistantMessage["stopReason"];
  completion_tokens: number;
  visible_chars: number;
};

interface GroundedRepair {
  check: (proposed: string) => string | undefined;
  onRetry: (reason: string, stats: CompletionStats) => void;
}

const repairInstructions = new Map([
  ["unsupported_numeric_claim", "只用相应引用能核对的政策数值、日期和单位。使用无序列表和无编号标题，省略自行推算的条目总数、无证据的示例或日期。"],
  ["missing_or_unknown_reference", "每项结论后写原样 [doc_id]，只引用本轮 evidence 中存在的完整文档编号。"],
  ["comparison_project_omitted", "逐个回答本次比较所列项目，并分别引用各项目的相应来源。"],
  ["version_evidence_omitted", "分别引用对应现行和历史依据，标明旧版状态和生效、修订或替代信息。"],
  ["absence_without_full_document", "改为直接说明现行条款或更新公告明确的要求，以及旧示例所载内容。不要用节选断言完整文书从未包含某项规定。"],
  ["conflict_evidence_omitted", "按本轮模式给出现行规则、待确认且未生效的线索与 Owner 确认建议，分别引用对应证据。"],
  ["response_format", "输出简洁完整的正文和原样引用编号，完成所有列表项，不输出外部链接或重复总结。"],
]);

function completionStats(message: AssistantMessage): CompletionStats {
  return {
    finish_reason: message.stopReason,
    completion_tokens: message.usage.output,
    visible_chars: message.content.reduce((total, part) => total + (part.type === "text" ? part.text.trim().length : 0), 0),
  };
}

function completionStream(message: AssistantMessage) {
  const stream = createAssistantMessageEventStream();
  stream.push({ type: "start", partial: message });
  if (message.stopReason === "error" || message.stopReason === "aborted") {
    stream.push({ type: "error", reason: message.stopReason, error: message });
  } else {
    stream.push({ type: "done", reason: message.stopReason, message });
  }
  return stream;
}

async function requestNonStreaming(context: Context, signal: AbortSignal, maxTokens: number) {
  const message: AssistantMessage = {
    role: "assistant", api: model.api, provider: model.provider, model: model.id,
    timestamp: Date.now(), content: [], stopReason: "error",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  try {
    const messages = [
      ...(context.systemPrompt ? [{ role: "system", content: context.systemPrompt }] : []),
      ...context.messages.flatMap(part => part.role === "user" && typeof part.content === "string"
        ? [{ role: "user", content: part.content }]
        : []),
    ];
    const response = await fetch(baseUrl + "/chat/completions", {
      method: "POST", signal, headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({ model: modelId, messages, temperature: 0, max_tokens: maxTokens, stream: false }),
    });
    if (!response.ok) return completionStream(message);
    const completion = await response.json() as {
      model?: string;
      usage?: { completion_tokens?: number; prompt_tokens?: number; total_tokens?: number };
      choices?: { finish_reason?: string; message?: { content?: unknown } }[];
    };
    const choice = completion.choices?.[0];
    const { usage } = completion;
    message.responseModel = completion.model;
    message.usage.input = usage?.prompt_tokens ?? 0;
    message.usage.output = usage?.completion_tokens ?? 0;
    message.usage.totalTokens = usage?.total_tokens ?? message.usage.input + message.usage.output;
    if (choice?.finish_reason === "stop" && typeof choice.message?.content === "string") {
      message.stopReason = "stop";
      if (choice.message.content.trim()) message.content = [{ type: "text", text: choice.message.content }];
    } else if (choice?.finish_reason === "length") {
      message.stopReason = "length";
    }
    return completionStream(message);
  } catch {
    if (signal.aborted) message.stopReason = "aborted";
    return completionStream(message);
  }
}

export async function requestGroundedModel(
  context: Context,
  options?: SimpleStreamOptions,
  onEmpty?: (stats: CompletionStats) => void,
  repair?: GroundedRepair,
) {
  const deadline = AbortSignal.timeout(generationTimeoutMs);
  const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const maxTokens = Math.min(options?.maxTokens ?? generationMaxTokens, generationMaxTokens);
  const stream = requestModel(context, { ...options, signal, maxTokens });
  const completion = await stream.result();
  const draft = assistantText(completion);
  if (completion.stopReason === "stop" && !draft && !signal.aborted) {
    onEmpty?.(completionStats(completion));
    return requestNonStreaming(context, signal, maxTokens);
  }
  if (!draft || !repair || signal.aborted || completion.usage.output <= 0) return stream;
  const reason = repair.check(draft);
  const guidance = reason && repairInstructions.get(reason);
  const remaining = maxTokens - completion.usage.output;
  if (!reason || !guidance || remaining < 512) return stream;
  repair.onRetry(reason, completionStats(completion));
  const revised = requestModel({ ...context, messages: [...context.messages, {
    role: "user", timestamp: Date.now(), content: "上一份答复未通过证据校验。重新回答原问题且只使用原证据。" + guidance,
  }] }, { ...options, signal, maxTokens: remaining });
  const correction = assistantText(await revised.result());
  if (correction && !repair.check(correction)) return revised;
  return stream;
}
