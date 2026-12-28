import { getLocale, getTranslations } from "next-intl/server";
import { Dots } from "@/components/dots";
import { Card, Chip, Label, PageTitle, Select, SubmitButton, Textarea } from "@/components/ui";
import { guard } from "@/server/guard";
import { longDate } from "@/lib/format";
import { loadPortalIssues, raiseIssueAction } from "../portal.actions";

export async function generateMetadata() {
  const t = await getTranslations("owner");
  return { title: t("nav.maintenance") };
}

const STATE = ["open", "assigned", "in_progress", "closed"] as const;

/** What is wrong in the owner's homes and how far it is, and a way to say so (spec 17 §17.5; persona: the owner). */
export default async function OwnerMaintenance() {
  const [t, locale] = await Promise.all([getTranslations("owner"), getLocale()]);
  const v = await guard(() => loadPortalIssues());
  return (
    <div className="flex flex-col gap-4">
      <div>
        <PageTitle>{t("nav.maintenance")}</PageTitle>
        <p className="mt-1 text-sm text-muted">{t("maintenanceHint")}</p>
      </div>
      <Card>
        {v.issues.length === 0 ? <p className="text-sm text-muted">{t("noIssues")}</p> : null}
        <ul className="divide-y divide-border">
          {v.issues.map((i) => (
            <li
              key={i.id}
              className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
              data-testid="owner-issue"
            >
              <div className="min-w-0">
                <p className="font-semibold whitespace-pre-line" dir="auto">
                  {i.description}
                </p>
                <p className="mt-0.5 text-sm text-muted">
                  <Dots
                    parts={[
                      longDate(i.createdAt.slice(0, 10), locale),
                      i.propertyTitle,
                      i.rebilled && t("billedToYou"),
                    ]}
                  />
                </p>
              </div>
              <Chip color={i.state === "closed" ? "success" : "warning"} size="sm">
                {t(`issueState.${STATE.find((s) => s === i.state) ?? "open"}`)}
              </Chip>
            </li>
          ))}
        </ul>
      </Card>
      {v.properties.length > 0 ? (
        <Card title={t("raiseIssue")}>
          <form action={raiseIssueAction} className="flex flex-col gap-3 text-sm">
            {v.properties.length === 1 ? (
              <input type="hidden" name="home" value={v.properties[0]!.id} />
            ) : (
              <Select
                label={t("property")}
                name="home"
                options={v.properties.map((p) => ({ value: p.id, label: p.title }))}
              />
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="issue-description">{t("describe")}</Label>
              <Textarea
                id="issue-description"
                name="description"
                rows={3}
                required
                data-testid="issue-description"
              />
            </div>
            <div>
              <SubmitButton testId="raise-issue" pendingLabel={t("raising")}>
                {t("raise")}
              </SubmitButton>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
