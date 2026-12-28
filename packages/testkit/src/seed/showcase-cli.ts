import { connect } from "@pms/db";
import { seedShowcase, SHOWCASE_PASSWORD } from "./showcase.js";

const handle = await connect();
if (handle.driver === "pglite") await handle.migrate();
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
