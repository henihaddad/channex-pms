import type { ReactNode } from "react";
import { Brand, SecureLine, SiteHeader, SiteMain } from "@/components/site";
import { cn } from "@/components/ui";

/**
 * The frame of a page that somebody reaches by a link in a message (spec 10 §10.4c, §10.5b): the
 * host's name, a dark head with the one thing it is about, and white cards under it.
 */
export function Shell({
  brand,
  secure,
  children,
  className,
}: {
  brand: string;
  secure: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <>
      <SiteHeader brand={<Brand name={brand} />}>
        <SecureLine>{secure}</SecureLine>
      </SiteHeader>
      <SiteMain
        id="main"
        className={cn("flex max-w-[560px] flex-col gap-4 pt-6 pb-12 sm:pt-10", className)}
      >
        {children}
      </SiteMain>
    </>
  );
}

export function Hero({
  eyebrow,
  over,
  title,
  line,
  testId,
}: {
  eyebrow?: string;
  /** Small words that belong to the title: "To pay", over the amount. */
  over?: string;
  title: string;
  line?: string;
  testId: string;
}) {
  return (
    <section
      className="relative flex flex-col gap-2 overflow-hidden rounded-[20px] bg-foreground p-5 text-white sm:p-8"
      data-testid={testId}
    >
      <div className="bridge-rail absolute inset-x-0 top-0 h-[3px]" aria-hidden="true" />
      {eyebrow ? (
        <p className="text-xs font-semibold tracking-[0.08em] text-accent-soft uppercase">
          {eyebrow}
        </p>
      ) : null}
      <h1 className="font-display text-[30px] leading-tight font-extrabold tracking-[-0.025em] sm:text-[38px]">
        {over ? (
          <span className="mb-0.5 block text-sm font-semibold tracking-normal text-rail-foreground">
            {over}{" "}
          </span>
        ) : null}
        <span className="tabular-nums" data-testid={over ? "pay-amount" : undefined}>
          {title}
        </span>
      </h1>
      {line ? <p className="text-sm text-rail-foreground sm:text-[15px]">{line}</p> : null}
    </section>
  );
}

export function Sheet({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section
      className={cn(
        "flex flex-col gap-4 rounded-2xl border border-border bg-surface p-5",
        className,
      )}
    >
      {children}
    </section>
  );
}
