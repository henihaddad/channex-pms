import { getTranslations } from "next-intl/server";
import { May } from "@/components/doors";
import {
  Card,
  EmptyState,
  Field,
  PageHeader,
  Select,
  SubmitButton,
  TextareaField,
} from "@/components/ui";
import { guard } from "@/server/guard";
import {
  addCrewMemberAction,
  createChecklistAction,
  createCrewAction,
  loadCrewsAndChecklists,
} from "../operations.actions";

export async function generateMetadata() {
  const t = await getTranslations("operations");
  return { title: t("crewsTitle") };
}

/** The task types a checklist can be written for (spec 08 §8.7). */
const CHECKLIST_TYPES = ["changeover", "departure", "mid_stay", "deep"] as const;

/** Crews & checklists (spec 08 §8.6–8.7). Persona: the operations coordinator. */
export default async function CrewsPage() {
  const t = await getTranslations("operations");
  const tb = await getTranslations("operations.board");
  const { crews, checklists, homes } = await guard(() => loadCrewsAndChecklists());
  const onMap = homes.filter((h) => h.lat && h.lng);
  const startOf = (c: { lat: string | null; lng: string | null }) =>
    c.lat ? onMap.find((h) => h.lat === c.lat && h.lng === c.lng) : undefined;
  const type = (k: string) => (tb.has(`type.${k}`) ? tb(`type.${k}`) : k);
  const crewRole = (k: string) => (t.has(`crewRole.${k}`) ? t(`crewRole.${k}`) : k);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("crewsTitle")} description={t("crewsLead")} />
      <May do="turnover:assign">
        <Card title={t("addCrew")}>
          <form
            action={createCrewAction}
            className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4"
            data-testid="crew-form"
          >
            <Field label={t("crewName")} name="name" />
            <Field label={t("serviceArea")} name="serviceArea" required={false} />
            <Select label={t("crewStart")} name="startsAt">
              <option value="">{t("crewStartNone")}</option>
              {onMap.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.title}
                </option>
              ))}
            </Select>
            <SubmitButton pendingLabel={t("adding")}>{t("addCrew")}</SubmitButton>
            <p className="text-xs text-muted sm:col-span-2 lg:col-span-4">
              {t("crewStartHint")}
              {onMap.length < homes.length
                ? ` ${t("crewStartMissing", { n: homes.length - onMap.length })}`
                : ""}
            </p>
          </form>
        </Card>
      </May>
      {crews.length === 0 ? (
        <Card>
          <EmptyState title={t("noCrews")} description={t("noCrewsHint")} />
        </Card>
      ) : null}
      {crews.map((c) => (
        <Card
          key={c.id}
          title={c.name}
          description={
            [
              c.serviceArea,
              startOf(c) && t("crewStartsAt", { home: `\u2068${startOf(c)!.title}\u2069` }),
            ]
              .filter(Boolean)
              .join(" · ") || undefined
          }
        >
          {c.members.length === 0 ? (
            <p className="text-sm text-muted">{t("noMembers")}</p>
          ) : (
            <ul className="mb-3 text-sm">
              {c.members.map((m) => (
                <li key={m.userId}>
                  {m.name} · {crewRole(m.role)}
                </li>
              ))}
            </ul>
          )}
          <May do="turnover:assign">
            <form action={addCrewMemberAction} className="flex flex-wrap items-start gap-3">
              <input type="hidden" name="crewId" value={c.id} />
              <Field
                id={`email-${c.id}`}
                label={t("memberEmail")}
                name="email"
                type="email"
                autoComplete="off"
                spellCheck={false}
                description={t("memberEmailHint")}
                className="min-w-64 flex-1"
              />
              <Select id={`role-${c.id}`} name="role" label={t("crewRoleLabel")} className="w-52">
                <option value="cleaner">{crewRole("cleaner")}</option>
                <option value="lead">{crewRole("lead")}</option>
              </Select>
              <SubmitButton variant="secondary" className="sm:mt-6.5" pendingLabel={t("adding")}>
                {t("addMember")}
              </SubmitButton>
            </form>
          </May>
        </Card>
      ))}
      <Card title={t("checklists")}>
        {checklists.length === 0 ? (
          <p className="mb-3 text-sm text-muted">{t("noChecklists")}</p>
        ) : (
          <ul className="mb-3 text-sm">
            {checklists.map((c) => (
              <li key={c.id}>
                {c.name} · {type(c.taskType)} ·{" "}
                {t("checklistItems", {
                  n: c.items.length,
                  photos: c.items.filter((i) => i.requiresPhoto).length,
                })}
              </li>
            ))}
          </ul>
        )}
        <May do="checklist:manage">
          <form
            action={createChecklistAction}
            className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3"
            data-testid="checklist-form"
          >
            <Field label={t("checklistName")} name="checklistName" />
            <Select name="taskType" label={t("taskType")}>
              {CHECKLIST_TYPES.map((k) => (
                <option key={k} value={k}>
                  {type(k)}
                </option>
              ))}
            </Select>
            <TextareaField
              label={t("checklistItemsLabel")}
              description={t("checklistItemsHint")}
              name="items"
              rows={4}
              className="sm:col-span-3"
              defaultValue={t("checklistDefault")}
            />
            <SubmitButton variant="secondary" pendingLabel={t("adding")}>
              {t("addChecklist")}
            </SubmitButton>
          </form>
        </May>
      </Card>
    </div>
  );
}
