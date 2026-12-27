import { rulesBlocks, SIGNATURE_BOX } from "@pms/core";
import { cn } from "./ui";

/** The rules of a stay as paragraphs, lists and headings, on the guest's page and on paper. */
export function RulesText({
  text,
  locale,
  className,
}: {
  text: string;
  locale: string;
  className?: string;
}) {
  return (
    <div
      lang={locale}
      dir="auto"
      className={cn("flex flex-col gap-3 text-sm leading-relaxed", className)}
    >
      {rulesBlocks(text).map((b, i) =>
        b.kind === "heading" ? (
          <h3 key={i} className="mt-2 font-semibold first:mt-0">
            {b.lines[0]}
          </h3>
        ) : b.kind === "list" ? (
          <ul key={i} className="flex list-disc flex-col gap-1 ps-5">
            {b.lines.map((l, j) => (
              <li key={j}>{l}</li>
            ))}
          </ul>
        ) : (
          <p key={i} className="whitespace-pre-line">
            {b.lines.join("\n")}
          </p>
        ),
      )}
    </div>
  );
}

/** A signature as it was drawn. */
export function Signature({
  path,
  label,
  className,
}: {
  path: string;
  label: string;
  className?: string;
}) {
  return (
    <svg
      viewBox={`0 0 ${SIGNATURE_BOX.width} ${SIGNATURE_BOX.height}`}
      role="img"
      aria-label={label}
      className={cn("w-56 text-foreground", className)}
    >
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
