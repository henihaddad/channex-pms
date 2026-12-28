import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { AuthCard, AuthFootnote, authLinkClass } from "../auth-card";
import { asApp } from "@/lib/as-app";
import { Alert } from "@/components/ui";
import { LoginForm } from "./login-form";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ link?: string }>;
}) {
  const [t, sp, locale] = await Promise.all([getTranslations("auth"), searchParams, getLocale()]);
  return {
    title: sp.link === "1" ? t("linkTitle") : t("signIn"),
    // a phone that came here from the code on a computer can be set up before it is signed in
    ...asApp(`/app.webmanifest?lang=${locale}`),
  };
}

/**
 * Sign in with a password, or have a sign-in link emailed (spec 02 §2.6). "Forgot?"
 * opens the link-only form: the link signs you in, and a second factor still applies. Somebody who has
 * just accepted an invitation with an account of their own reads that it worked.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ link?: string; next?: string; joined?: string; error?: string }>;
}) {
  const sp = await searchParams;
  // the action checks it is a same-site path before following it
  const next = typeof sp.next === "string" ? sp.next : "";
  const t = await getTranslations("auth");
  const linkOnly = sp.link === "1";
  return (
    <AuthCard title={linkOnly ? t("linkTitle") : t("signIn")}>
      {sp.joined === "1" ? <Alert tone="success">{t("joined")}</Alert> : null}
      {sp.error === "invalid" ? <Alert>{t("linkInvalid")}</Alert> : null}
      {linkOnly ? <p className="-mt-2 text-sm text-muted">{t("linkHint")}</p> : null}
      <LoginForm
        linkOnly={linkOnly}
        next={next}
        labels={{
          email: t("email"),
          password: t("password"),
          submit: t("signIn"),
          submitting: t("signingIn"),
          forgot: t("forgot"),
          or: t("or"),
          emailLink: t("emailLink"),
          sending: t("sendingLink"),
        }}
      />
      <AuthFootnote>
        {linkOnly ? (
          <Link className={authLinkClass} href="/login">
            {t("backToPassword")}
          </Link>
        ) : (
          <>
            {t("noAccount")}{" "}
            <Link className={authLinkClass} href="/signup">
              {t("signUp")}
            </Link>
          </>
        )}
      </AuthFootnote>
    </AuthCard>
  );
}
