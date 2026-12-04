import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";

const requests: { stream: boolean; model: string; max_tokens: number; temperature: number; messages: unknown[] }[] = [];
let includeStreamAnswer = false;
const plannedAnswers: string[] = [];
const server = createServer(async (request, response) => {
  const parts = [];
  for await (const part of request) parts.push(part);
  const body = JSON.parse(Buffer.concat(parts).toString());
  requests.push(body);
  const info = { id: "grounding-fixture", created: 1, model: "fixture" };
  if (body.stream) {
    response.setHeader("content-type", "text/event-stream");
    const chunk = (delta: object, finish_reason: string | null) =>
      "data: " + JSON.stringify({ ...info, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] }) + "\n\n";
    response.write(chunk({ role: "assistant", reasoning_content: "private fixture reasoning" }, null));
    const text = plannedAnswers.shift() ?? (includeStreamAnswer ? "合规正文。" : "");
    if (text) response.write(chunk({ content: text }, null));
    response.write(chunk({}, "stop"));
    response.write("data: " + JSON.stringify({ ...info, object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 15, completion_tokens: 9, total_tokens: 24 } }) + "\n\n");
    response.end("data: [DONE]\n\n");
  } else {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ...info, choices: [{ finish_reason: "stop", message: {
      role: "assistant", reasoning_content: "another private fixture", content: "恢复后的合规正文。",
    } }], usage: { prompt_tokens: 15, completion_tokens: 8, total_tokens: 23 } }));
  }
});

await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address !== "string");
process.env.DEEPSEEK_BASE_URL = "http://127.0.0.1:" + address.port + "/v1";
process.env.DEEPSEEK_MODEL = "fixture";
const { requestGroundedModel, assistantText } = await import("../src/model.js");
const { validateModelAnswer } = await import("../src/evidence.js");
after(() => new Promise<void>(resolve => server.close(() => resolve())));

const context = { systemPrompt: "仅答正文", messages: [{ role: "user" as const, content: "查规则", timestamp: 1 }] };

test("a complete SSE response ending without text retries once with equivalent non-streaming settings", async () => {
  const records: unknown[] = [];
  const completion = await (await requestGroundedModel(context, undefined, stats => records.push(stats))).result();
  assert.equal(assistantText(completion), "恢复后的合规正文。");
  assert.deepEqual(records, [{ finish_reason: "stop", completion_tokens: 9, visible_chars: 0 }]);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(({ stream }) => stream), [true, false]);
  const first = requests[0];
  const second = requests[1];
  assert.equal(first.model, second.model);
  assert.equal(first.temperature, second.temperature);
  assert.equal(first.max_tokens, second.max_tokens);
  assert.deepEqual(first.messages, second.messages);
  assert(!JSON.stringify(completion).includes("private fixture"));
});

test("a valid streamed answer is returned without recovery or duplicate model spend", async () => {
  includeStreamAnswer = true;
  const start = requests.length;
  const completion = await (await requestGroundedModel(context, undefined, () => assert.fail("unexpected retry"))).result();
  assert.equal(assistantText(completion), "合规正文。");
  assert.equal(requests.length - start, 1);
});

const policy = { doc_id: "qianchuan:1", project_id: "qianchuan" as const, text: "至少达到10单才可申请。", title: "公开规则", status: "active" };
const route = { query: "需要多少单？", categories: [], candidates: [], explicit: [], intent: "single" as const, projects: [policy.project_id] };
const good = "至少10单才可申请。[qianchuan:1]";
const unsupportedNumber = "至少99单才可申请。[qianchuan:1]";
const unknownReference = "至少10单才可申请。[qianchuan:2]";
function repair(reasons: string[]) {
  return {
    check(draft: string) {
      let reason: string | undefined;
      validateModelAnswer(draft, [policy], route, "direct_answer", undefined, failure => { reason = failure; });
      return reason;
    },
    onRetry(reason: string) { reasons.push(reason); },
  };
}

test("an unsupported numeric draft is repaired once within the original token budget", async () => {
  plannedAnswers.push(unsupportedNumber, good);
  const start = requests.length;
  const reasons: string[] = [];
  const completion = await (await requestGroundedModel(context, { maxTokens: 1_000 }, undefined, repair(reasons))).result();
  assert.equal(assistantText(completion), good);
  assert.deepEqual(reasons, ["unsupported_numeric_claim"]);
  const [first, second] = requests.slice(start);
  assert.equal(requests.length - start, 2);
  assert.equal(second.model, first.model);
  assert.equal(second.max_tokens, first.max_tokens - 9);
  assert.deepEqual(second.messages.slice(0, -1), first.messages);
  assert.match(JSON.stringify(second.messages.at(-1)), /政策数值/);
  assert(!JSON.stringify(second.messages).includes(unsupportedNumber));
});

test("a revision with an unknown citation is not treated as grounded and cannot trigger a third call", async () => {
  plannedAnswers.push(unsupportedNumber, unknownReference);
  const start = requests.length;
  const reasons: string[] = [];
  const checker = repair(reasons);
  const completion = await (await requestGroundedModel(context, undefined, undefined, checker)).result();
  assert.equal(checker.check(assistantText(completion)), "unsupported_numeric_claim");
  assert.equal(requests.length - start, 2);
  assert.deepEqual(reasons, ["unsupported_numeric_claim"]);
});
