"use client";

import { createContext, use, useState, type ReactNode } from "react";

const Currency = createContext("");

/**
 * Around a form in which a property is picked (a select named `propertyId`): every amount in it is in
 * that property's currency, and `CurrencyUnit` says which one that is.
 */
export function PropertyCurrency({
  properties,
  children,
}: {
  properties: ReadonlyArray<{ id: string; currency: string }>;
  children: ReactNode;
}) {
  const [picked, setPicked] = useState(properties[0]?.id);
  return (
    <Currency value={properties.find((p) => p.id === picked)?.currency ?? ""}>
      <div
        className="contents"
        onChange={(e) => {
          const field = e.target as HTMLElement as HTMLSelectElement;
          if (field.name === "propertyId") setPicked(field.value);
        }}
      >
        {children}
      </div>
    </Currency>
  );
}

export const CurrencyUnit = () => use(Currency);
