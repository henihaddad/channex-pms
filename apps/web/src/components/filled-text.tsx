import type { FilledPiece } from "@pms/core";
import { variableWords, type SayWords } from "@/components/message-words";
import { cn } from "@/components/ui";

/**
 * A message as the guest gets it. What comes from the stay, the listing or the guide is tinted, so
 * that whoever writes it sees what changes from guest to guest.
 */
export function FilledText({
  pieces,
  t,
  className,
  testId,
}: {
  pieces: readonly FilledPiece[];
  /** Names what has no value: nobody has to know how a variable is spelled to read a preview. */
  t: SayWords;
  className?: string;
  testId?: string;
}) {
  return (
    <p
      dir="auto"
      data-testid={testId}
      className={cn(
        "rounded-card rounded-ss-md bg-surface-secondary px-4 py-3 text-start text-sm leading-relaxed break-words whitespace-pre-wrap [unicode-bidi:plaintext]",
        className,
      )}
    >
      {pieces.map((p, i) =>
        p.variable ? (
          <bdi
            key={i}
            className={cn(
              "-mx-0.5 rounded-[4px] box-decoration-clone px-0.5",
              p.open
                ? "bg-danger-soft text-danger-soft-foreground"
                : "bg-accent-soft/70 text-accent-soft-foreground",
            )}
          >
            {p.open ? `[${variableWords(p.variable, t)}]` : p.text}
          </bdi>
        ) : (
          p.text
        ),
      )}
    </p>
  );
}
