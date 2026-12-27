/** The networks by the codes processors and channels use for them. */
const NETWORKS: Record<string, string> = {
  visa: "Visa",
  vi: "Visa",
  mastercard: "Mastercard",
  mc: "Mastercard",
  amex: "American Express",
  american_express: "American Express",
  ax: "American Express",
  discover: "Discover",
  ds: "Discover",
  diners: "Diners Club",
  dn: "Diners Club",
  dc: "Diners Club",
  jcb: "JCB",
  jc: "JCB",
  unionpay: "UnionPay",
  cu: "UnionPay",
  maestro: "Maestro",
  to: "Maestro",
  cartes_bancaires: "CB",
};

/** "visa" and "**** 4242" → "Visa •••• 4242": what somebody recognises a card by. */
export function cardName(brand: string | null | undefined, masked?: string | null): string {
  const code = (brand ?? "").trim();
  const network =
    NETWORKS[code.toLowerCase().replaceAll(" ", "_")] ??
    code.charAt(0).toUpperCase() + code.slice(1);
  return [network, (masked ?? "").replace(/[*xX]/g, "•")].filter(Boolean).join(" ") || "Card";
}
