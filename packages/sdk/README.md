# @channex-pms/sdk

Typed client for the Channex PMS public API (`/api/v1`). Apache-2.0, no workspace dependencies:
integrations, plugins and scripts can depend on it without inheriting the Sustainable Use License
of the core.

```ts
import { createClient } from "@channex-pms/sdk";

const pms = createClient({ baseUrl: "https://pms.example", token: accessToken, orgId });
const properties = await pms.properties.list();
const grid = await pms.ari.grid({ from: "2026-10-01", to: "2026-10-30" });
await pms.ari.editRates({
  propertyId,
  edits: [{ ratePlanId, date: "2026-10-05", values: { rate: 12000 }, expectedVersion: 3 }],
});
```

With an API key from Settings → API & AI (it carries its organization, no `orgId` needed):

```ts
const pms = createClient({ baseUrl: "https://app.otabridge.com", token: process.env.OTAB_KEY });
const { arrivals, needsYou } = await pms.today();
await pms.ari.setPrices({
  propertyId,
  firstNight: "2026-12-19",
  lastNight: "2026-12-21",
  priceMinor: 15500,
});
const { conversations } = await pms.conversations.list({ filter: "needs_reply" });
await pms.conversations.send(
  conversations[0].id,
  conversations[0].propertyId,
  "Yes, free parking.",
);
const tax = await pms.reports.run("city_tax", { period: "last_month" }); // rows, totals, units
const { opportunities } = await pms.opportunities.list({ kind: "gap" }); // nights nobody can book
const [gap] = opportunities;
const { undoId } = await pms.opportunities.take({
  propertyId: gap.propertyId,
  opportunityId: gap.opportunityId,
});
await pms.ari.undo(undoId, gap.propertyId); // back to how it was
const { guestsOwe } = await pms.moneyDue(); // who should have paid by now, and whose turn it is
const [late] = guestsOwe.filter((g) => g.whoseTurn === "host" && g.canAsk);
if (late) await pms.reservations.askToPay(late.reservationId, late.propertyId); // one letter
const { writtenNowhere } = await pms.answers.get(); // what guests ask and nobody has written down
await pms.properties.writeInGuide(propertyId, {
  section: "amenities",
  text: "The iron is in the hall cupboard.",
  confirm: true,
});
const { lastMonth } = await pms.answers.set({ propertyId, on: true }); // only plays last month
if (lastMonth && lastMonth.withoutAPerson > 0)
  await pms.answers.set({ propertyId, on: true, confirm: true });
```

The same operations are an MCP server at `/api/mcp` for Claude. The OpenAPI document is served at `/api/v1/openapi.json`. Money is integer minor units; dates are
ISO calendar dates in the property's timezone.
