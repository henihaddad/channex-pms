/** Glue text, already localised by the caller: core holds no copy and no i18n. */
export interface ReplyPhrases {
  /** Opening line with the guest's name already in it, e.g. "Hi Ana," */
  greeting: string;
  /** Closing line, e.g. "Let me know if you need anything else." */
  closing: string;
  /** Label per `<kind>_<field>` key, e.g. `{ wifi_name: "Network" }`. */
  fieldLabels?: Readonly<Record<string, string>>;
}
