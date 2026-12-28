import Anthropic from "@anthropic-ai/sdk";
import type { AssistantAnswer, AssistantFailure, AssistantPort, AssistantRequest } from "@pms/core";

type Fetch = NonNullable<ConstructorParameters<typeof Anthropic>[0]>["fetch"];
type Result = Anthropic.Beta.BetaMessage;

/** Long enough for a model that thinks first, short enough for a person who waits. */
const TIMEOUT_MS = 60_000;
const MAX_TOKENS = 16_000;
/**
 * Models that refused the optional settings once: not every model takes an effort level or a
 * fallback, and asking twice every time would double the wait.
 */
const plainModels = new Set<string>();

/**
 * Claude, on the organization's own key (spec 09 §9.3a). The key and the address are given, never
 * read from this process's environment: one server answers for many organizations.
 */
export class ClaudeAssistant implements AssistantPort {
  private readonly client: Anthropic;

  constructor(apiKey: string, o: { fetch?: Fetch } = {}) {
    this.client = new Anthropic({
      apiKey,
      baseURL: "https://api.anthropic.com",
      timeout: TIMEOUT_MS,
      maxRetries: 1,
      ...(o.fetch ? { fetch: o.fetch } : {}),
    });
  }

  async models(): ReturnType<AssistantPort["models"]> {
    try {
      const page = await this.client.models.list({ limit: 100 });
      // newest first, as the API lists them; a model on its way out is not offered
      const models = page.data
        .filter((m) => m.lifecycle === undefined || m.lifecycle === "active")
        .map((m) => ({ id: m.id, name: m.display_name }));
      return models.length > 0 ? { ok: true, models } : { ok: false, why: "no_model" };
    } catch (e) {
      return { ok: false, why: failure(e) };
    }
  }

  async write(r: AssistantRequest): Promise<AssistantAnswer> {
    try {
      return read(await this.ask(r, !plainModels.has(r.model)));
    } catch (e) {
      if (!(e instanceof Anthropic.BadRequestError) || plainModels.has(r.model))
        return { ok: false, why: failure(e) };
    }
    try {
      const answer = read(await this.ask(r, false));
      plainModels.add(r.model);
      return answer;
    } catch (e) {
      return { ok: false, why: failure(e) };
    }
  }

  private ask(r: AssistantRequest, settings: boolean): Promise<Result> {
    return this.client.beta.messages.create({
      model: r.model,
      max_tokens: MAX_TOKENS,
      system: r.system,
      messages: [{ role: "user", content: r.text }],
      ...(settings
        ? {
            // a short message needs little thought, and a declined one a second opinion
            output_config: { effort: "low" as const },
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default" as const,
          }
        : {}),
    });
  }
}

function read(m: Result): AssistantAnswer {
  if (m.stop_reason === "refusal") return { ok: false, why: "refused" };
  if (m.stop_reason !== "end_turn" && m.stop_reason !== "stop_sequence")
    return { ok: false, why: "incomplete" };
  const text = m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  return text.trim() === "" ? { ok: false, why: "incomplete" } : { ok: true, text };
}

function failure(e: unknown): AssistantFailure {
  if (e instanceof Anthropic.AuthenticationError) return "bad_key";
  if (e instanceof Anthropic.PaymentRequiredError || e instanceof Anthropic.PermissionDeniedError)
    return "no_access";
  if (e instanceof Anthropic.NotFoundError) return "no_model";
  if (e instanceof Anthropic.RateLimitError) return "busy";
  // a timeout is a connection error too: nothing came back in time
  if (e instanceof Anthropic.APIConnectionError) return "unreachable";
  if (e instanceof Anthropic.APIError)
    return typeof e.status === "number" && e.status >= 500 ? "busy" : "rejected";
  return "unreachable";
}
