"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import type { RepairRow } from "@pms/db";
import { parseAmount } from "@pms/core";
import { priceInput } from "@/components/calendar-price";
import { Dotted } from "@/components/dotted";
import { GuestsThere } from "@/components/guests-there";
import { default as Link } from "@/components/link";
import { Photos } from "@/components/photos";
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  Facts,
  Field,
  FieldError,
  Figure,
  Label,
  TextareaField,
} from "@/components/ui";
import { currencySign, dayMonth, elapsed, money } from "@/lib/format";
import { placeName } from "@/lib/place";
import type { RepairsPage } from "@/server/repairs";
import { Urgency, type Say } from "./repairs";
import { saveRepairAction } from "./repairs.actions";

const linkLook = "font-semibold text-accent underline underline-offset-2";

/** One repair, opened: who was called, what was done, what it cost, who pays, and the room. */
export function RepairSheet({
  r,
  can,
  now,
  onClose,
  say,
}: {
  r: RepairRow;
  can: RepairsPage["can"];
  now: string;
  onClose: () => void;
  say: Say;
}) {
  const t = useTranslations("repairs");
  const to = useTranslations("operations");
  const locale = useLocale();
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const costId = useId();
  const [cost, setCost] = useState(priceInput(r.costMinor ?? undefined, r.currency, locale));
  // before anybody wrote a cost, who pays is what the owner's agreement says
  const [charge, setCharge] = useState(
    r.rebillToOwner || (r.costMinor === null && r.state !== "closed" && r.ownerPays === true),
  );
  const [onSale, setOnSale] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [badCost, setBadCost] = useState(false);
  const [busy, start] = useTransition();

  const place = placeName(r.propertyTitle, r.unitName);
  const closed = r.state === "closed";
  const settled = r.expense === "approved" || r.expense === "billed";
  const via =
    r.reportedVia === "guest" || r.reportedVia === "cleaner" || r.reportedVia === "owner"
      ? r.reportedVia
      : "staff";

  /** `fixed`: true closes it, false opens it again, nothing keeps it as it is. */
  const save = (fixed?: boolean) => {
    const fd = new FormData(form.current!);
    const written = cost.trim();
    const costMinor = written === "" ? null : parseAmount(written, r.currency);
    setBadCost(written !== "" && costMinor === null);
    setError(null);
    if (written !== "" && costMinor === null) return document.getElementById(costId)?.focus();
    start(async () => {
      try {
        const a = await saveRepairAction({
          issueId: r.id,
          vendor: String(fd.get("vendor") ?? ""),
          outcome: String(fd.get("outcome") ?? ""),
          costMinor,
          rebillToOwner: costMinor !== null && charge && r.ownerPays === true,
          ...(fixed === undefined ? {} : { fixed }),
          ...(fixed && r.block && can.block ? { backOnSale: onSale } : {}),
        });
        if ("error" in a) return setError(a.error);
        say({
          text:
            fixed === undefined
              ? t("saved")
              : fixed === false
                ? t("reopened", { place })
                : r.block && can.block && onSale
                  ? t("fixedOnSale", { place })
                  : t("fixedDone", { place }),
        });
        router.refresh();
        onClose();
      } catch {
        setError(t("errors.failed"));
      }
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      placement="side"
      title={place}
      testId="repair-sheet"
      description={
        <Dotted
          parts={[
            to(`board.issue.${r.state}`),
            to(`board.via.${via}`),
            elapsed(r.createdAt, new Date(now), locale),
            r.assigneeName,
          ]}
        />
      }
      footer={
        can.change ? (
          <>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => save()}
              data-testid="repair-save"
            >
              {busy ? t("saving") : t("save")}
            </Button>
            {closed ? (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => save(false)}
                data-testid="repair-reopen"
              >
                {t("reopen")}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => save(true)}
                data-testid="repair-fixed"
              >
                {t("fixed")}
              </Button>
            )}
          </>
        ) : (
          <Button variant="secondary" onClick={onClose}>
            {t("close")}
          </Button>
        )
      }
    >
      <div className="rounded-control bg-default p-3.5 text-sm leading-relaxed">
        <Urgency severity={r.severity} />
        <span className="whitespace-pre-line" dir="auto">
          {r.description}
        </span>
      </div>
      <Photos
        photos={r.photos.map((p) => ({
          ...{ id: p.id, takenAt: p.takenAt, of: r.description },
          src: `/api/v1/repairs/photos/${p.id}`,
        }))}
        zone={r.zone}
      />
      {r.stays ? (
        <GuestsThere stays={r.stays} zone={r.zone} nowMs={new Date(now).getTime()} />
      ) : null}
      {r.threadId && can.messages ? (
        <p className="text-sm">
          <Link href={`/inbox?thread=${r.threadId}`} className={linkLook}>
            {t("openThread")}
          </Link>
        </p>
      ) : null}
      {r.taskId && can.cleans ? (
        <p className="text-sm">
          <Link href={`/operations/cleans/${r.taskId}`} className={linkLook}>
            {t("openClean")}
          </Link>
        </p>
      ) : null}
      {can.change ? (
        <form
          ref={form}
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <Field
            name="vendor"
            label={t("vendor")}
            description={t("vendorHint")}
            defaultValue={r.vendor ?? undefined}
            required={false}
            maxLength={200}
            autoComplete="off"
          />
          <TextareaField
            name="outcome"
            label={t("outcome")}
            rows={3}
            maxLength={2000}
            defaultValue={r.outcome}
          />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={costId}>{t("cost")}</Label>
            <Figure
              id={costId}
              label={t("costIn", { currency: r.currency })}
              value={cost}
              onChange={(v) => {
                setCost(v);
                setBadCost(false);
              }}
              before={<span dir="ltr">{currencySign(r.currency, locale)}</span>}
              bad={badCost}
              disabled={settled}
              describedBy={badCost ? `${costId}-err` : settled ? `${costId}-hint` : undefined}
              className="w-40"
              testId="repair-cost"
            />
            {badCost ? (
              <FieldError id={`${costId}-err`}>
                {t("costBad", { example: priceInput(4550, "EUR", locale) })}
              </FieldError>
            ) : null}
            {settled ? (
              <p id={`${costId}-hint`} className="text-xs text-muted">
                {t("settledHint")}
              </p>
            ) : null}
          </div>
          {r.ownerPays === null ? null : r.ownerPays ? (
            <Checkbox
              checked={charge}
              onChange={setCharge}
              disabled={settled}
              description={r.expense === null ? t("chargeHint") : undefined}
              testId="repair-charge"
            >
              {t("charge")}
            </Checkbox>
          ) : (
            <p className="text-sm text-muted">{t("yours")}</p>
          )}
          {!closed && r.block && can.block ? (
            <Checkbox
              checked={onSale}
              onChange={setOnSale}
              description={t("backOnSaleHint", { day: dayMonth(r.block.until, locale) })}
              testId="repair-on-sale"
            >
              {t("backOnSale")}
            </Checkbox>
          ) : null}
        </form>
      ) : (
        <Facts
          items={[
            ...(r.vendor ? [[t("vendor"), r.vendor] as [string, string]] : []),
            ...(r.outcome ? [[t("outcome"), r.outcome] as [string, string]] : []),
            ...(r.costMinor === null
              ? []
              : [
                  [
                    t("cost"),
                    <bdi key="cost" dir="ltr">
                      {money(r.costMinor, r.currency, locale)}
                    </bdi>,
                  ] as [string, React.ReactNode],
                ]),
          ]}
        />
      )}
      {r.expense ? (
        <p className="text-sm text-muted" data-testid="repair-expense" data-expense={r.expense}>
          {t(`expense.${r.expense}`)}
          {can.expenses ? (
            <>
              {" "}
              <Link href="/owners/expenses" className={linkLook}>
                {t("openExpenses")}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      {error ? <Alert>{error}</Alert> : null}
    </Dialog>
  );
}
