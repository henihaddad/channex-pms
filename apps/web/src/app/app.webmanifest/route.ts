import { appManifest } from "@/server/app-manifest";
import { publicRoute } from "@/server/public";

/** The app on a Home Screen: `?lang=fr`, and `?for=cleaner` for the page of whoever cleans. */
export const GET = publicRoute("app_manifest", (req) => appManifest(req.nextUrl.searchParams));
