import { getTranslations } from "next-intl/server";
import { LinkGone } from "./link-gone";

/**
 * A link that opens nothing: an old one, or one that lost a piece on its way. Whoever holds it has
 * no other way in, so the page says who can help, in the language of their phone.
 */
export default async function NoSuchLink() {
  const t = await getTranslations("cleaner.gone");
  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-3 bg-background p-6"
      data-testid="link-gone"
    >
      <h1 className="font-display text-2xl font-bold">{t("title")}</h1>
      <p className="text-sm leading-relaxed">{t("body")}</p>
      <LinkGone />
    </main>
  );
}
