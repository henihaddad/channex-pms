import { useTranslations } from "next-intl";
import { LinkedText } from "./linked-text";

/**
 * The host's own words on how to pay them, exactly as they wrote them (spec 10 §10.4c): instead of
 * a card field where no card can be charged, or under it as another way.
 */
export function HowToPay({ words, besides = false }: { words: string; besides?: boolean }) {
  const t = useTranslations("book");
  return (
    <div className="flex flex-col gap-1.5" data-testid="how-to-pay">
      <h3 className="font-sans text-sm font-semibold text-foreground">
        {t(besides ? "otherWays" : "howToPay")}
      </h3>
      <p
        className="rounded-xl bg-default px-3.5 py-3 text-sm leading-relaxed whitespace-pre-line text-foreground wrap-anywhere"
        dir="auto"
      >
        <LinkedText>{words}</LinkedText>
      </p>
    </div>
  );
}
