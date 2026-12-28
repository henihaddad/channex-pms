import { getTranslations } from "next-intl/server";
import Link from "@/components/link";
import { AuthCard, AuthFootnote, authLinkClass } from "../auth-card";
import { StepUpForm } from "./step-up-form";

export async function generateMetadata() {
  const t = await getTranslations("auth");
  return { title: t("stepUpTitle") };
}

/** Sensitive actions (`!` cells in spec 02 §2.4) ask for the password again within a five-minute window. */
export default async function StepUpPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; again?: string }>;
}) {
  const { next = "/", again } = await searchParams;
  const t = await getTranslations("auth");
  return (
    <AuthCard title={t("stepUpTitle")}>
      <p className="-mt-2 text-sm text-muted">{t(again ? "stepUpAgain" : "stepUpHint")}</p>
      <StepUpForm
        next={again ? `${next}${next.includes("?") ? "&" : "?"}confirmed=1` : next}
        labels={{ password: t("password"), submit: t("stepUpSubmit") }}
      />
      <AuthFootnote>
        {t("stepUpForgot")}{" "}
        <Link className={authLinkClass} href="/login?forgot=1">
          {t("stepUpChoose")}
        </Link>
      </AuthFootnote>
    </AuthCard>
  );
}
