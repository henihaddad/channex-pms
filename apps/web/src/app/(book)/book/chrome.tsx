import { getTranslations } from "next-intl/server";
import { LogoMark } from "@/components/logo";
import { Brand, SecureLine, SiteFooter, SiteHeader, SiteLink } from "@/components/site";

/**
 * The booking site's header and footer, which wear the manager's name. Embedded in a manager's own
 * site (`embed=1`) neither is drawn: the host page has its own.
 */
export async function BookHeader({
  org,
  embed,
  secure,
}: {
  org: { id: string; name: string };
  embed?: boolean;
  /** Checkout: a padlock line instead of the site navigation. */
  secure?: boolean;
}) {
  if (embed) return null;
  const t = await getTranslations("book");
  const home = `/book?org=${org.id}`;
  return (
    <SiteHeader brand={<Brand name={org.name} href={home} />}>
      {secure ? (
        <SecureLine>{t("secureCheckout")}</SecureLine>
      ) : (
        <>
          <SiteLink href={`${home}#stays`} className="hidden sm:inline">
            {t("ourPlaces")}
          </SiteLink>
          <SiteLink href={`${home}#why`} className="hidden sm:inline">
            {t("whyDirect")}
          </SiteLink>
          <SiteLink href="/guest" pill>
            <span className="hidden sm:inline">{t("manageBooking")}</span>
            <span className="sm:hidden">{t("myBooking")}</span>
          </SiteLink>
        </>
      )}
    </SiteHeader>
  );
}

export async function BookFooter({
  org,
  embed,
}: {
  org: { id: string; name: string };
  embed?: boolean;
}) {
  const t = await getTranslations("book");
  if (embed)
    return (
      <footer className="mx-auto mt-8 w-full max-w-[1200px] px-4 pb-4 text-xs text-muted">
        <p>{t("poweredBy")}</p>
      </footer>
    );
  return (
    <SiteFooter
      left={
        <>
          <LogoMark size={18} />
          <span>© {org.name} · </span>
          <span>
            {t("engineBy")} <strong className="text-foreground">OTAbridge</strong>
          </span>
        </>
      }
      right={
        <SiteLink href="/guest" className="text-accent hover:text-accent-soft-foreground">
          {t("manageBooking")}
        </SiteLink>
      }
    />
  );
}
