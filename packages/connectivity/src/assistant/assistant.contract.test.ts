import { beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeAssistant } from "./claude.js";
import { CompatibleAssistant } from "./compatible.js";

/** What goes over the wire and what every answer turns into, with no network. */

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  body: Record<string, unknown> | null;
}
const sent: Sent[] = [];
let answers: Array<{ status: number; body: unknown } | Error> = [];
const wire = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  sent.push({
    url: input instanceof Request ? input.url : String(input),
    method: init?.method ?? "GET",
    headers: new Headers(init?.headers),
    body:
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null,
  });
  const a = answers.length > 1 ? answers.shift()! : answers[0]!;
  if (a instanceof Error) throw a;
  return new Response(JSON.stringify(a.body), {
    status: a.status,
    headers: { "content-type": "application/json", "retry-after-ms": "1" },
  });
};
const ask = { model: "model-a", system: "Translate.", text: "<message>\nHola\n</message>" };
const message = (o: { stop?: string; text?: string } = {}) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "model-a",
  content: [
    { type: "thinking", thinking: "", signature: "s" },
    { type: "text", text: o.text ?? "Hello" },
  ],
  stop_reason: o.stop ?? "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 3 },
});
const error = (type: string) => ({ type: "error", error: { type, message: "no" } });

beforeEach(() => {
  sent.length = 0;
  answers = [];
});

describe("Claude on the organization's key", () => {
  it("sends the key it was given to the real address, whatever this process has set", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-of-the-server");
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://elsewhere.example");
    answers = [{ status: 200, body: message() }];
    expect(await new ClaudeAssistant("sk-of-the-host", { fetch: wire }).write(ask)).toEqual({
      ok: true,
      text: "Hello",
    });
    vi.unstubAllEnvs();
    const [r] = sent;
    expect(new URL(r!.url).origin).toBe("https://api.anthropic.com");
    expect(new URL(r!.url).pathname).toBe("/v1/messages");
    expect(r!.headers.get("authorization")).toBe("Bearer sk-of-the-host");
    expect(r!.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(r!.body).toEqual({
      model: "model-a",
      max_tokens: 16000,
      system: "Translate.",
      messages: [{ role: "user", content: "<message>\nHola\n</message>" }],
      output_config: { effort: "low" },
      fallbacks: "default",
    });
  });

  it("asks again without the optional settings when a model does not take them, and remembers", async () => {
    answers = [
      { status: 400, body: error("invalid_request_error") },
      { status: 200, body: message() },
    ];
    const small = { ...ask, model: "model-small" };
    const claude = new ClaudeAssistant("k", { fetch: wire });
    expect(await claude.write(small)).toEqual({ ok: true, text: "Hello" });
    expect(sent).toHaveLength(2);
    expect(Object.keys(sent[1]!.body!).sort()).toEqual([
      "max_tokens",
      "messages",
      "model",
      "system",
    ]);
    await claude.write(small);
    expect(sent).toHaveLength(3);
    expect(sent[2]!.body).not.toHaveProperty("fallbacks");
  });

  it.each([
    [{ status: 200, body: message({ stop: "refusal", text: "" }) }, "refused"],
    [{ status: 200, body: message({ stop: "max_tokens", text: "Hel" }) }, "incomplete"],
    [{ status: 200, body: message({ text: "  " }) }, "incomplete"],
    [{ status: 401, body: error("authentication_error") }, "bad_key"],
    [{ status: 402, body: error("billing_error") }, "no_access"],
    [{ status: 403, body: error("permission_error") }, "no_access"],
    [{ status: 404, body: error("not_found_error") }, "no_model"],
    [{ status: 400, body: error("invalid_request_error") }, "rejected"],
    [{ status: 429, body: error("rate_limit_error") }, "busy"],
    [{ status: 529, body: error("overloaded_error") }, "busy"],
    [new TypeError("fetch failed"), "unreachable"],
  ])("turns %j into a reason, never an exception", async (answer, why) => {
    answers = [answer];
    const model = `model-${why}-${String(Math.random())}`;
    expect(await new ClaudeAssistant("k", { fetch: wire }).write({ ...ask, model })).toEqual({
      ok: false,
      why,
    });
  });

  it("lists the models that are still open to new use, newest first", async () => {
    const m = (id: string, lifecycle: string) => ({
      type: "model",
      id,
      display_name: id.toUpperCase(),
      created_at: "2026-10-01T00:00:00Z",
      lifecycle,
    });
    answers = [
      {
        status: 200,
        body: {
          data: [m("b", "active"), m("a", "deprecated"), m("c", "active")],
          has_more: false,
          first_id: "b",
          last_id: "c",
        },
      },
    ];
    expect(await new ClaudeAssistant("k", { fetch: wire }).models()).toEqual({
      ok: true,
      models: [
        { id: "b", name: "B" },
        { id: "c", name: "C" },
      ],
    });
    expect(new URL(sent[0]!.url).pathname).toBe("/v1/models");
    answers = [{ status: 401, body: error("authentication_error") }];
    expect(await new ClaudeAssistant("k", { fetch: wire }).models()).toEqual({
      ok: false,
      why: "bad_key",
    });
  });
});

describe("a model on the operator's own server", () => {
  const local = (key: string | null = null) =>
    new CompatibleAssistant("http://localhost:11434/v1/", key, wire);

  it("speaks the common chat interface and drops the thinking aloud", async () => {
    answers = [
      {
        status: 200,
        body: {
          choices: [{ message: { content: "<think>hm</think>\nHello" }, finish_reason: "stop" }],
        },
      },
    ];
    expect(await local("local-key").write(ask)).toEqual({ ok: true, text: "\nHello" });
    expect(sent[0]!.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(sent[0]!.headers.get("authorization")).toBe("Bearer local-key");
    expect(sent[0]!.body).toEqual({
      model: "model-a",
      messages: [
        { role: "system", content: "Translate." },
        { role: "user", content: "<message>\nHola\n</message>" },
      ],
      stream: false,
    });
  });

  it.each([
    [
      { status: 200, body: { choices: [{ message: { content: "He" }, finish_reason: "length" }] } },
      "incomplete",
    ],
    [{ status: 200, body: {} }, "incomplete"],
    [{ status: 401, body: {} }, "bad_key"],
    [{ status: 404, body: {} }, "no_model"],
    [{ status: 503, body: {} }, "busy"],
    [new TypeError("connect ECONNREFUSED"), "unreachable"],
  ])("turns %j into a reason", async (answer, why) => {
    answers = [answer];
    expect(await local().write(ask)).toEqual({ ok: false, why });
  });

  it("lists what the server has", async () => {
    answers = [{ status: 200, body: { data: [{ id: "small:8b" }, { nope: 1 }] } }];
    expect(await local().models()).toEqual({
      ok: true,
      models: [{ id: "small:8b", name: "small:8b" }],
    });
    answers = [{ status: 200, body: { data: [] } }];
    expect(await local().models()).toEqual({ ok: false, why: "no_model" });
  });
});
