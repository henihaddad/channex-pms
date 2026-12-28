"use client";

import { useId, useState } from "react";
import { DEFAULT_COLOUR, hexColour, hostPalette } from "@pms/core";
import { Description, FieldError, Input, Label } from "./ui";

/**
 * A colour, picked by eye or typed ("#0f766e"), with a button in it beside: what a host chooses
 * here is what guests press. Empty means the product's own.
 */
export function ColourField({
  label,
  hint,
  name,
  defaultValue,
  error,
  words,
}: {
  label: string;
  hint: string;
  name: string;
  defaultValue: string;
  error?: string | undefined;
  words: { pick: string; example: string };
}) {
  const id = useId();
  const [value, setValue] = useState(defaultValue);
  const seen = hostPalette(value) ?? hostPalette(DEFAULT_COLOUR)!;
  const wrong = value.trim() !== "" && hexColour(value) === null;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={words.pick}
          value={seen.accent}
          onChange={(e) => setValue(e.target.value)}
          className="h-10.5 w-12 shrink-0 cursor-pointer rounded-control border border-border-control bg-surface p-1"
          data-testid={`${name}-picker`}
        />
        <Input
          id={id}
          name={name}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={DEFAULT_COLOUR}
          spellCheck={false}
          autoComplete="off"
          dir="ltr"
          maxLength={7}
          className="w-28"
          aria-invalid={wrong || Boolean(error) || undefined}
          aria-describedby={`${id}-hint`}
        />
        <span
          aria-hidden="true"
          className="ms-1 inline-flex h-9 items-center rounded-full px-4 text-sm font-semibold"
          style={{ background: seen.accent, color: seen.ink }}
        >
          {words.example}
        </span>
      </div>
      {error ? <FieldError>{error}</FieldError> : null}
      <Description id={`${id}-hint`}>{hint}</Description>
    </div>
  );
}
