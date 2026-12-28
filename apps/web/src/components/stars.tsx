/**
 * Five stars from a rating out of ten (channels send 0–10; Airbnb's 1–5 arrive doubled). They are a
 * drawing: the figure stands beside them, or in a word for screen readers.
 */
export function Stars({ rating }: { rating: number }) {
  const n = Math.round(rating / 2);
  return (
    <span className="text-warning" aria-hidden="true">
      {"★".repeat(n)}
      <span className="text-border">{"★".repeat(5 - n)}</span>
    </span>
  );
}
