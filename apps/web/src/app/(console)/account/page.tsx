import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import type { AccountView } from "@pms/core";
import { Card, Chip, PageHeader, SubmitButton } from "@/components/ui";
import { elapsed } from "@/lib/format";
import { loadAccount } from "@/server/account";
import { guard } from "@/server/guard";
import { signOutDeviceAction, signOutElsewhereAction } from "./account.actions";
import { NameForm, PasswordForm } from "./forms";
import { TwoStep } from "./two-step";

export async function generateMetadata() {
  const t = await getTranslations("account");
  return { title: t("title") };
}

/**
 * Somebody's own account (spec 02 §2.6a; personas: everybody who signs in): their name, their
 * password, the second step and where they are signed in. No role is asked for: it is theirs.
 */
export default async function AccountPage() {
  const [account, t, locale, messages] = await Promise.all([
    guard(() => loadAccount()),
    getTranslations("account"),
    getLocale(),
    getMessages(),
  ]);
  return (
    <NextIntlClientProvider locale={locale} messages={{ account: messages.account }}>
      <div className="flex flex-col gap-5" data-testid="account-page">
        <PageHeader title={t("title")} description={t("lead")} titleOnPhone={false} />
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
          <div className="flex flex-col gap-5">
            <Card title={t("password.title")}>
              <PasswordForm old={account.oldPassword} email={account.email} />
            </Card>
            <Card title={t("you.title")}>
              <NameForm name={account.name} email={account.email} />
            </Card>
          </div>
          <div className="flex flex-col gap-5">
            <TwoStep
              on={account.twoStep}
              left={account.recoveryCodesLeft}
              asksPassword={account.oldPassword === "asked"}
            />
            <Devices devices={account.devices} />
          </div>
        </div>
      </div>
    </NextIntlClientProvider>
  );
}

/** The ones used last are in sight; somebody with many presses "everywhere else" anyway. */
const IN_SIGHT = 5;

async function Devices({ devices }: { devices: AccountView["devices"] }) {
  const [t, locale] = await Promise.all([getTranslations("account.devices"), getLocale()]);
  const elsewhere = devices.filter((d) => !d.here).length;
  const rest = devices.slice(IN_SIGHT);
  const list = (some: AccountView["devices"]) => (
    <ul className="divide-y divide-border">
      {some.map((d) => (
        <li
          key={d.id}
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
          data-testid="device"
          data-here={d.here}
        >
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
              <bdi>{d.name ?? t("unnamed")}</bdi>
              {d.here ? (
                <Chip size="sm" color="accent">
                  {t("here")}
                </Chip>
              ) : null}
            </p>
            <p className="text-sm text-muted">
              {d.here ? t("now") : t("seen", { ago: elapsed(d.lastSeenAt, new Date(), locale) })}
            </p>
          </div>
          {d.here ? null : (
            <form action={signOutDeviceAction}>
              <input type="hidden" name="device" value={d.id} />
              <SubmitButton variant="secondary" size="sm" testId="sign-out-device">
                {t("signOut")}
              </SubmitButton>
            </form>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <Card title={t("title")}>
      <div className="-mt-3" data-testid="devices">
        {list(devices.slice(0, IN_SIGHT))}
        {rest.length > 0 ? (
          <details className="border-t border-border">
            <summary className="w-fit cursor-pointer py-3 text-sm font-semibold text-muted hover:text-foreground">
              {t("more", { n: rest.length })}
            </summary>
            {list(rest)}
          </details>
        ) : null}
      </div>
      <div className="flex flex-col items-start gap-3 border-t border-border pt-4">
        {elsewhere > 0 ? (
          <form action={signOutElsewhereAction}>
            <SubmitButton variant="secondary" testId="sign-out-elsewhere">
              {t("everywhere")}
            </SubmitButton>
          </form>
        ) : null}
        <p className="text-sm text-muted">{t(elsewhere > 0 ? "soon" : "only")}</p>
      </div>
    </Card>
  );
}
