import type {
  AssistantAnswer,
  AssistantFailure,
  AssistantModel,
  AssistantPort,
  AssistantRequest,
} from "@pms/core";
import { withoutEnding } from "@pms/core";

/**
 * A model on the operator's own machine, behind the chat interface most local servers speak
 * (`/models` and `/chat/completions`). Self-hosted only: the address is typed by a person, so a
 * hosted server must never call it (spec 09 §9.3a).
 */
export class CompatibleAssistant implements AssistantPort {
  private readonly base: string;
  constructor(
    baseUrl: string,
    private readonly apiKey: string | null,
    private readonly fetcher: typeof fetch = fetch,
    private readonly timeoutMs = 120_000,
  ) {
    this.base = withoutEnding(baseUrl, "/");
  }

  async models(): ReturnType<AssistantPort["models"]> {
    const r = await this.call("GET", "/models");
    if (!r.ok) return r;
    const data = (r.body as { data?: unknown }).data;
    const models = (Array.isArray(data) ? data : []).flatMap((m): AssistantModel[] => {
      const id = (m as { id?: unknown } | null)?.id;
      return typeof id === "string" && id !== "" ? [{ id, name: id }] : [];
    });
    return models.length > 0 ? { ok: true, models } : { ok: false, why: "no_model" };
  }

  async write(q: AssistantRequest): Promise<AssistantAnswer> {
    const r = await this.call("POST", "/chat/completions", {
      model: q.model,
      messages: [
        { role: "system", content: q.system },
        { role: "user", content: q.text },
      ],
      stream: false,
    });
    if (!r.ok) return r;
    const choice = (
      r.body as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }> }
    ).choices?.[0];
    const content = choice?.message?.content;
    // models that think aloud put it in front of the answer
    const text =
      typeof content === "string" ? content.replace(/^\s*<think>[\s\S]*?<\/think>/u, "") : "";
    if (choice?.finish_reason === "length" || text.trim() === "")
      return { ok: false, why: "incomplete" };
    return { ok: true, text };
  }

  private async call(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<{ ok: true; body: unknown } | { ok: false; why: AssistantFailure }> {
    let res: Response;
    try {
      res = await this.fetcher(`${this.base}${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      return { ok: false, why: "unreachable" };
    }
    if (res.ok) {
      try {
        return { ok: true, body: await res.json() };
      } catch {
        return { ok: false, why: "rejected" };
      }
    }
    if (res.status === 401) return { ok: false, why: "bad_key" };
    if (res.status === 402 || res.status === 403) return { ok: false, why: "no_access" };
    if (res.status === 404) return { ok: false, why: "no_model" };
    if (res.status === 429 || res.status >= 500) return { ok: false, why: "busy" };
    return { ok: false, why: "rejected" };
  }
}
