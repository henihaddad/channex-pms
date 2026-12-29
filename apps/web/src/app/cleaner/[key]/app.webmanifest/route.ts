import { getTranslations } from "next-intl/server";
import { APP_LOOKS } from "@/lib/app-icons";
import { through } from "@/lib/link";
import { notFound } from "@/server/errors";
import { currentLink } from "@/server/link";
import { MINE } from "@/server/notices";
import { withPermission } from "@/server/with-permission";

/** The page behind a link as an app on a Home Screen: it opens with the link, not with a password. */
export const GET = withPermission.route(
  "notification:manage_own",
  { ...MINE, input: () => currentLink() },
  async (_ctx, link) => {
    if (!link) throw notFound();
    const page = through(link.key, "/cleaner");
    const t = await getTranslations("cleaner");
    const app = {
      ...{ lang: link.locale, dir: link.locale === "ar" ? "rtl" : "ltr" },
      ...APP_LOOKS,
      // two links on one phone are two apps: neither opens the pages of the other
      ...{ id: page, start_url: page, scope: page },
      ...{ name: `${t("title")} · ${link.orgName}`, short_name: link.orgName },
    };
    return Response.json(app, {
      headers: { "content-type": "application/manifest+json", "cache-control": "no-store" },
    });
  },
);
