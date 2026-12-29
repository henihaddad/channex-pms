/** What a form for a payment hears back from its action (spec 10 §10.4d). */
export interface PayStep {
  /** One more with every answer: the page knows that it was answered, and starts its fields anew. */
  round?: number;
  /** Refused: why, and what to do now, in the reader's own language. */
  declined?: string;
  /** To be finished elsewhere: a page of the processor's own, or what their script asks the bank with. */
  requiresAction?: string;
  /** Nobody knows yet what became of it: the page asks again by itself, and nobody pays twice. */
  waiting?: boolean;
}
