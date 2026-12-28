import { getTranslations } from "next-intl/server";
import { SiteMain } from "@/components/site";

export async function generateMetadata() {
  const t = await getTranslations("system");
  return { title: t("notFoundTitle") };
}

/** For a guest whose link was cut off: the console's way back would lead to a sign-in page. */
export default async function NotFound() {
  const t = await getTranslations("system");
  return (
    <SiteMain id="main" className="max-w-[640px] py-20">
      <h1 className="font-display text-[32px] font-extrabold tracking-[-0.025em] text-foreground">
        {t("notFoundTitle")}
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">{t("notFoundGuest")}</p>
    </SiteMain>
  );
}
