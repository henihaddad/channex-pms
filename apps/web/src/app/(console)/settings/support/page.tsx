import { getLocale, getTranslations } from "next-intl/server";
import { May } from "@/components/doors";
import { Card, Field, Label, SectionTitle, SubmitButton } from "@/components/ui";
import { clock, dayClock, instant } from "@/lib/format";
import { guard } from "@/server/guard";
import { dayHere } from "@/server/today";
import {
  decideImpersonationAction,
  grantSupportAccessAction,
  loadSupport,
  revokeSupportAccessAction,
} from "./support.actions";

export async function generateMetadata() {
  const t = await getTranslations("support");
  return { title: t("title") };
}

/** Support (spec 12 §12.6, spec 02 §2.7): pre-granted access, impersonation approvals, the diagnostics bundle. */
export default async function SupportPage() {
  const [t, locale, { zone }] = await Promise.all([
    getTranslations("support"),
    getLocale(),
    dayHere(),
  ]);
  const v = await guard(() => loadSupport());
  return (
    <div className="space-y-6">
      <SectionTitle>{t("title")}</SectionTitle>
      <Card title={t("accessTitle")}>
        <p className="text-xs text-muted">{t("accessHint")}</p>
        {v.access ? (
          <div className="mt-2 flex items-center gap-3 text-sm">
            <span data-testid="support-access-active">
              {t("active", { time: dayClock(v.access.expiresAt, zone, locale) })}
            </span>
            <May do="org:update">
              <form action={revokeSupportAccessAction}>
                <SubmitButton variant="secondary" testId="revoke-support-access" size="sm">
                  {t("revoke")}
                </SubmitButton>
              </form>
            </May>
          </div>
        ) : (
          <May do="org:update">
            <form action={grantSupportAccessAction} className="mt-2 flex items-end gap-2">
              <Field label={t("hours")} name="hours" type="number" defaultValue="24" />
              <Label>
                <input type="checkbox" name="writeAllowed" /> {t("writeAllowed")}
              </Label>
              <SubmitButton testId="grant-support-access">{t("grant")}</SubmitButton>
            </form>
          </May>
        )}
      </Card>
      <Card title={t("requests")}>
        {v.requests.length === 0 ? <p className="text-sm text-muted">{t("noRequests")}</p> : null}
        <ul className="mt-1 space-y-2 text-sm" data-testid="impersonation-requests">
          {v.requests.map((r) => (
            <li
              key={r.id}
              className="rounded border border-border p-2"
              data-testid="impersonation-request"
              data-state={r.state}
            >
              <p>
                <strong>{r.state}</strong> · {t("reason")}: {r.reason} · {t("operator")}:{" "}
                {r.operatorId.slice(0, 8)} · {dayClock(r.createdAt, zone, locale)}
                {r.breakGlass ? " · break-glass" : ""}
              </p>
              {r.state === "requested" ? (
                <May do="org:update">
                  <div className="mt-1 flex gap-2">
                    {(["approve", "approve_write", "deny"] as const).map((d) => (
                      <form key={d} action={decideImpersonationAction}>
                        <input type="hidden" name="id" value={r.id} />
                        <input type="hidden" name="decision" value={d} />
                        <SubmitButton variant="secondary" testId={`impersonation-${d}`} size="sm">
                          {d === "approve"
                            ? t("approve")
                            : d === "approve_write"
                              ? t("approveWrite")
                              : t("deny")}
                        </SubmitButton>
                      </form>
                    ))}
                  </div>
                </May>
              ) : null}
              {r.transcript.length ? (
                <details className="mt-1 text-xs">
                  <summary>{r.transcript.length} actions</summary>
                  <ul>
                    {r.transcript.map((x, i) => (
                      <li key={i}>
                        {clock(instant(x.at), zone, locale)} {x.action}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
      <Card title={t("diagnostics")}>
        <p className="text-xs text-muted">{t("diagnosticsHint")}</p>
        <a
          className="mt-2 inline-block text-sm underline"
          href="/api/v1/support/diagnostics"
          data-testid="download-diagnostics"
        >
          {t("downloadDiagnostics")}
        </a>
        <p className="mt-2 text-xs text-muted">
          {t("version")}: {v.version}
        </p>
      </Card>
    </div>
  );
}
