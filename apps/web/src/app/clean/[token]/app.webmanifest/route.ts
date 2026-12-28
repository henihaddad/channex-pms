import { cleanerLanguage } from "@pms/core";
import { cleanWords } from "@/components/clean-words";
import { manifestResponse } from "@/server/app-manifest";
import { asCleaner } from "@/server/clean-link";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";

/** A cleaner's page as an app of its own: it opens at their address, in their language (§8.7a). */
export const GET = publicRoute("cleaner_link", async (_req, params) => {
  const token = String(params.token);
  const cleaner = await asCleaner(token, ({ cleaner: c }) => Promise.resolve(c));
  if (!cleaner) throw notFound();
  const lang = cleanerLanguage(cleaner.language);
  return manifestResponse({
    // the same person keeps the same app when their address is replaced
    id: `/clean?for=${cleaner.id}`,
    name: cleanWords(lang)("title"),
    lang,
    start: `/clean/${token}`,
  });
});
