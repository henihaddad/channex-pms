import { connect, sql } from "@pms/db";
import { seedShowcase, SHOWCASE_PASSWORD } from "./showcase.js";

if (!process.env.DATABASE_URL && !process.env.PGLITE_DATA_DIR) {
  // without a database of its own this would fill one in memory and throw it away
  console.error(
    "There is no database to fill. Copy .env.example to .env, then run `pnpm infra:up` and `pnpm db:migrate`.",
  );
  process.exit(1);
}
const handle = await connect();
if (handle.driver === "pglite") await handle.migrate();
else {
  const there = await handle.db.execute(sql`select to_regclass('public.organization') as "table"`);
  if (!(there.rows[0] as { table: string | null } | undefined)?.table) {
    console.error("The database has no tables yet. Run `pnpm db:migrate` first.");
    process.exit(1);
  }
}
const stamp = process.argv[2] ?? "";
const seed = await seedShowcase(handle.db, {
  stamp,
  ...(process.env.PMS_MASTER_KEY ? { masterKeyHex: process.env.PMS_MASTER_KEY } : {}),
  ...(process.env.NEXT_PUBLIC_APP_URL ? { appUrl: process.env.NEXT_PUBLIC_APP_URL } : {}),
});
console.log(
  JSON.stringify(
    {
      signInWith: seed.owner.email,
      password: SHOWCASE_PASSWORD,
      organization: seed.slug,
      team: Object.values(seed.team).map((u) => u.email),
      bookings: seed.bookings,
      pagesToTry: seed.pages,
      orgId: seed.orgId,
      properties: seed.propertyIds,
    },
    null,
    2,
  ),
);
await handle.close();
