"use client";

import { useRef } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Input, Select } from "@/components/ui";

/**
 * Search and the property filter in one line: Enter or the glass searches, choosing a property
 * filters at once, so there is no third button to find in a narrow list.
 */
export function InboxFilter({
  view,
  query,
  property,
  properties,
}: {
  view: string;
  query: string;
  property: string;
  properties: ReadonlyArray<{ id: string; title: string }>;
}) {
  const t = useTranslations("replies.filter");
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const go = (q: string, place: string) => {
    const to = new URLSearchParams({ view });
    if (q.trim() !== "") to.set("q", q.trim());
    if (place !== "") to.set("property", place);
    router.push(`/inbox?${to.toString()}`);
  };
  return (
    <form
      role="search"
      className="flex items-center gap-2 border-b border-default px-3.5 py-2.5"
      data-testid="inbox-search"
      onSubmit={(e) => {
        e.preventDefault();
        go(input.current?.value ?? "", property);
      }}
    >
      <div className="relative min-w-0 flex-1">
        <Input
          ref={input}
          type="search"
          name="q"
          defaultValue={query}
          placeholder={t("search")}
          aria-label={t("searchLabel")}
          variant="secondary"
          className="h-8 w-full pe-9 text-[13px]"
        />
        <button
          type="submit"
          aria-label={t("submit")}
          className="absolute inset-y-0 end-0 grid w-9 place-items-center text-muted hover:text-foreground"
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.8-3.8" />
          </svg>
        </button>
      </div>
      {properties.length > 1 ? (
        <Select
          name="property"
          value={property}
          onChange={(v) => go(input.current?.value ?? "", v)}
          aria-label={t("property")}
          size="sm"
          className="w-34 shrink-0"
        >
          <option value="">{t("allProperties")}</option>
          {properties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </Select>
      ) : null}
    </form>
  );
}
