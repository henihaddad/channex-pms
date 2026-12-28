import { getTranslations } from "next-intl/server";
import Link from "@/components/link";
import { AuthCard, AuthFootnote, authLinkClass } from "../auth-card";
import { TotpForm } from "./totp-form";

export async function generateMetadata() {
  const t = await getTranslations("auth");
  return { title: t("totpTitle") };
}

/** The second step (spec 02 §2.6): the code an app shows, or a recovery code when the phone is lost. */
export default async function TotpPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; lost?: string }>;
}) {
  const t = await getTranslations("auth");
  const { next, lost } = await searchParams;
  const after = typeof next === "string" ? next : "";
  const recovery = lost === "1";
  const other = new URLSearchParams({
    ...(after ? { next: after } : {}),
    ...(recovery ? {} : { lost: "1" }),
  });
  return (
    <AuthCard title={t("totpTitle")}>
      <p className="-mt-2 text-sm text-muted">{t(recovery ? "recoveryHint" : "totpHint")}</p>
      <TotpForm
        key={recovery ? "recovery" : "app"}
        labels={{ code: t(recovery ? "recoveryCode" : "code"), submit: t("continue") }}
        next={after}
        recovery={recovery}
      />
      <AuthFootnote>
        <Link className={authLinkClass} href={`/totp?${other.toString()}`}>
          {t(recovery ? "useApp" : "phoneLost")}
        </Link>
      </AuthFootnote>
    </AuthCard>
  );
}
