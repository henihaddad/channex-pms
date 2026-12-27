import { missingText, type SayDesk } from "@/components/check-in-desk-text";
import { cn } from "@/components/ui";
import type { MissingGuest } from "@/server/check-in-desk";

/** "Rui Reis: passport number, date of birth", guest by guest; nobody's answer is ever shown. */
export function MissingGuests({
  missing,
  most = 3,
  t,
  className,
}: {
  missing: readonly MissingGuest[];
  /** Guests there is room for; the rest are counted. */
  most?: number;
  t: SayDesk;
  className?: string;
}) {
  if (missing.length === 0) return null;
  // whoever has not begun at all is one line, however many they are
  const begun = missing.filter((m) => m.fields !== null);
  const nobody = missing.length - begun.length;
  const shown = begun.slice(0, most);
  return (
    <ul className={cn("flex flex-col gap-0.5 text-xs text-muted", className)}>
      {shown.map((m, i) => (
        <li key={i}>
          <bdi className="font-semibold text-foreground">{m.name}</bdi>:{" "}
          {missingText(m.fields ?? [], t)}
        </li>
      ))}
      {begun.length > shown.length ? (
        <li>{t("moreGuests", { n: begun.length - shown.length })}</li>
      ) : null}
      {nobody > 0 ? <li>{t("notNamed", { n: nobody })}</li> : null}
    </ul>
  );
}
