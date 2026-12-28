/** Explicit migration job (spec 14 §14.7): never run on boot. */
import { connect } from "../src/client.js";
import { giveRightsBack } from "../src/rights.js";

const handle = await connect();
console.log(`db: migrating (${handle.driver})`);
// before the migrations: a new one may have rights of its own to give
if (await giveRightsBack(handle.db))
  console.log("db: this came out of a backup, the app has its rights back");
await handle.migrate();
await handle.close();
console.log("db: migrations applied");
