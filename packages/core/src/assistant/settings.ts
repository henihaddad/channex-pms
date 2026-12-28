import { withoutEnding } from "../shared/trim.js";
import { DomainError } from "../shared/result.js";
import {
  ASSISTANT_FEATURES,
  ASSISTANT_PROVIDERS,
  ASSISTANT_TONES,
  type AssistantFeature,
  type AssistantProvider,
  type AssistantTone,
} from "./types.js";

export const ASSISTANT_NOTE_MAX = 1000;

/** What an organization decided about its model, without the key. */
export interface AssistantSettings {
  model: string;
  modelName: string;
  features: AssistantFeature[];
  tone: AssistantTone;
  /** How this host writes, in their own words. */
  instructions: string | null;
}

/** Where the model is, as typed into the form. */
export interface AssistantAddress {
  provider: AssistantProvider;
  baseUrl: string | null;
}

/**
 * The address of a model. On a server that many organizations share only Claude may be chosen: an
 * address somebody types would have our server call into its own network on their behalf.
 */
export function assistantAddress(
  raw: { provider: string; baseUrl?: string | null },
  o: { shared: boolean },
): AssistantAddress {
  const provider = ASSISTANT_PROVIDERS.find((p) => p === raw.provider);
  if (!provider) throw new DomainError("assistant.provider", "Unknown provider");
  if (provider === "claude") return { provider, baseUrl: null };
  if (o.shared)
    throw new DomainError("assistant.provider", "Your own server needs a self-hosted install");
  let url: URL;
  try {
    url = new URL((raw.baseUrl ?? "").trim());
  } catch {
    throw new DomainError("assistant.address", "Not an address");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search)
    throw new DomainError("assistant.address", "Not an address of a model server");
  return { provider, baseUrl: withoutEnding(`${url.origin}${url.pathname}`, "/") };
}

/** The rest of the form. Unknown words fall back to the careful choice, too long a note is cut. */
export function assistantSettings(raw: {
  model: string;
  modelName?: string | null;
  features?: readonly string[];
  tone?: string;
  instructions?: string | null;
}): AssistantSettings {
  const model = raw.model.trim();
  if (model === "") throw new DomainError("assistant.model", "No model chosen");
  const note = raw.instructions?.trim() ?? "";
  return {
    model,
    modelName: raw.modelName?.trim() || model,
    features: ASSISTANT_FEATURES.filter((f) => raw.features?.includes(f)),
    tone: ASSISTANT_TONES.find((x) => x === raw.tone) ?? "friendly",
    instructions: note === "" ? null : note.slice(0, ASSISTANT_NOTE_MAX),
  };
}
