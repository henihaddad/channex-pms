import { getLocale, getTranslations } from "next-intl/server";
import {
  AnchorButton,
  Card,
  Checkbox,
  Chip,
  SectionTitle,
  Select,
  SubmitButton,
} from "@/components/ui";
import { activityKeys } from "@/lib/activity";
import { colon, moment } from "@/lib/format";
import { guard } from "@/server/guard";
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

const TONE: Record<string, "warning" | "accent" | "success" | "default"> = {
  requested: "warning",
  approved: "accent",
  active: "success",
};

/** Support (spec 12 §12.6, spec 02 §2.7): pre-granted access, impersonation approvals, the diagnostics bundle. */
export default async function SupportPage() {
  const [t, ta, locale] = await Promise.all([
    getTranslations("support"),
    getTranslations("audit.what"),
    getLocale(),
  ]);
  const v = await guard(() => loadSupport());
  const at = (iso: string) => moment(iso, locale, v.zone);
  return (
    <div className="space-y-6">
      <SectionTitle>{t("title")}</SectionTitle>
      <Card title={t("accessTitle")} description={t("accessHint")}>
        {v.access ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span data-testid="support-access-active">
              {t(v.access.writeAllowed ? "activeWrites" : "active", {
                time: at(v.access.expiresAt),
              })}
            </span>
            <form action={revokeSupportAccessAction}>
              <SubmitButton variant="secondary" testId="revoke-support-access" size="sm">
                {t("revoke")}
              </SubmitButton>
            </form>
          </div>
        ) : (
          <form
            action={grantSupportAccessAction}
            className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end"
          >
            <div className="sm:w-48">
              <Select label={t("howLong")} name="hours" defaultValue="24">
                {[4, 24, 72].map((h) => (
                  <option key={h} value={h}>
                    {t("hoursOf", { n: h })}
                  </option>
                ))}
              </Select>
            </div>
            <Checkbox name="writeAllowed" className="sm:h-10.5">
              {t("writeAllowed")}
            </Checkbox>
            <SubmitButton testId="grant-support-access">{t("grant")}</SubmitButton>
          </form>
        )}
      </Card>
      <Card title={t("requests")}>
        {v.requests.length === 0 ? <p className="text-sm text-muted">{t("noRequests")}</p> : null}
        <ul className="flex flex-col gap-3 text-sm" data-testid="impersonation-requests">
          {v.requests.map((r) => (
            <li
              key={r.id}
              className="flex flex-col gap-2 rounded-card border border-border p-4"
              data-testid="impersonation-request"
              data-state={r.state}
            >
              <p className="flex flex-wrap items-center gap-2">
                <Chip size="sm" color={TONE[r.state] ?? "default"}>
                  {t.has(`state.${r.state}`) ? t(`state.${r.state}`) : r.state}
                </Chip>
                {r.breakGlass ? (
                  <Chip size="sm" color="danger">
                    {t("breakGlass")}
                  </Chip>
                ) : null}
                <span className="text-muted">
                  {at(r.createdAt)} · {t("operator")} {r.operatorId.slice(0, 8)}
                </span>
              </p>
              <p>
                {t("reason")}
                {colon(locale)}
                <bdi>{r.reason}</bdi>
              </p>
              {r.state === "requested" ? (
                <div className="flex flex-wrap gap-2">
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
              ) : null}
              {r.transcript.length ? (
                <details>
                  <summary className="cursor-pointer font-semibold text-accent">
                    {t("actions", { n: r.transcript.length })}
                  </summary>
                  <ul className="mt-2 flex flex-col gap-1">
                    {r.transcript.map((x, i) => {
                      const key = activityKeys(x.action, x.subject.split(":")[0] ?? "").find((k) =>
                        ta.has(k),
                      );
                      return (
                        <li key={i}>
                          <span className="text-muted">{at(x.at)}</span> {key ? ta(key) : x.action}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
      <Card title={t("diagnostics")} description={t("diagnosticsHint")}>
        <div className="flex flex-wrap items-center gap-3">
          <AnchorButton
            href="/api/v1/support/diagnostics"
            size="sm"
            data-testid="download-diagnostics"
          >
            {t("downloadDiagnostics")}
          </AnchorButton>
          <span className="text-xs text-muted">
            {t("version")}
            {colon(locale)}
            {v.version}
          </span>
        </div>
      </Card>
    </div>
  );
}
