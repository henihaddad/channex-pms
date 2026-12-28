import { sql } from "@pms/db";
import { container } from "@/server/container";
import { publicRoute } from "@/server/public";

export const dynamic = "force-dynamic";

/** Whether anybody could work with this service: it is set up, and its database answers. */
export const GET = publicRoute("health", async () => {
  const said = { service: "web", time: new Date().toISOString() };
  try {
    await (await container()).db.db.execute(sql`select 1`);
    return Response.json({ status: "ok", ...said });
  } catch (e) {
    console.error("[pms] not ready", e);
    return Response.json({ status: "unavailable", ...said }, { status: 503 });
  }
});
