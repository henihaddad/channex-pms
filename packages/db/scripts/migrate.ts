/** Explicit migration job (spec 14 §14.7): never run on boot. */
import { connect } from "../src/client.js";

const handle = await connect();
console.log(`db: migrating (${handle.driver})`);
if (await handle.migrate()) console.log("db: the app has the rights it needs on this server");
await handle.close();
console.log("db: migrations applied");
