import { between } from "../shared/trim.js";
import type {
  AssistantAnswer,
  AssistantFailure,
  AssistantModel,
  AssistantPort,
  AssistantRequest,
} from "./types.js";

/**
 * A stand-in for a model, for tests and for trying the screens without a key: it keeps what it was
 * sent and answers by a rule. The same words always give the same answer.
 */
export class FakeAssistant implements AssistantPort {
  readonly calls: AssistantRequest[] = [];
  constructor(
    private readonly answer: (r: AssistantRequest) => string | AssistantAnswer = FakeAssistant.echo,
    /** The models it offers, or why its key opens nothing. */
    private readonly known: AssistantModel[] | AssistantFailure = [
      { id: "demo-large", name: "Demo large" },
      { id: "demo-small", name: "Demo small" },
    ],
  ) {}

  static echo(this: void, r: AssistantRequest): string {
    const inner = between(r.text, "<message>\n", "\n</message>") ?? "";
    const to = between(r.system, "into ", ".");
    if (to) return `[${to}] ${inner}`;
    if (/edit a message/u.test(r.system)) return inner.replace(/\s+/gu, " ").trim();
    const decided = between(r.text, "<decided>\n", "\n</decided>");
    return decided
      ? `Hello,\n\n${decided}`
      : `Hello,\n\nI will check and come back to you.\n---\nWhat the guest asked`;
  }

  async models(): ReturnType<AssistantPort["models"]> {
    return typeof this.known === "string"
      ? { ok: false, why: this.known }
      : { ok: true, models: this.known };
  }
  async write(r: AssistantRequest): Promise<AssistantAnswer> {
    this.calls.push(r);
    const a = this.answer(r);
    return typeof a === "string" ? { ok: true, text: a } : a;
  }
}
