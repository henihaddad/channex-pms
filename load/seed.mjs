// Seeds a load-test tenant through the test hooks (PMS_TEST_HOOKS=1): sign up, 200 listings, one property with a webhook token.
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const stamp = Date.now().toString(36);
const email = `load-${stamp}@example.com`;
const password = "correct horse battery staple";

async function post(path, body) {
  const r = await fetch(`${BASE}/api/v1/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  // without its tenant every number that follows would be measured on refusals
  if (!r.ok) throw new Error(`${path} answered ${r.status}: ${await r.text()}`);
  return r.json();
}

const { orgId } = await post("auth/signup", {
  name: "Load",
  email,
  password,
  organizationName: "Load Co",
  slug: `load-${stamp}`,
  country: "PT",
  currency: "EUR",
});
const { propertyIds } = await post("test/seed-portfolio", {
  orgId,
  count: 200,
  days: 120,
  bookable: 200,
});
const { token } = await post("test/property", { orgId });
console.log(JSON.stringify({ email, password, orgId, propertyId: propertyIds[0], token }));
