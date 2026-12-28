"use client";

import { Fragment, useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import type { PaymentRule } from "@pms/core";
import { May } from "@/components/doors";
import {
  Button,
  Card,
  Chip,
  Input,
  Label,
  Select,
  TBody,
  THead,
  Table,
  Td,
  Th,
  Tr,
} from "@/components/ui";
import { bpsToPercent, decimalToMinor, minorToDecimal, percentToBps } from "@/lib/amounts";
import { channelLabel, money } from "@/lib/format";
import { deletePaymentRule, savePaymentRule, type PaymentRulesView } from "./payments.actions";

const empty = (): PaymentRule => ({
  id: "",
  name: "",
  trigger: "before_arrival",
  offsetDays: 14,
  amount: { kind: "remainder" },
  propertyIds: [],
  channels: ["direct"],
  enabled: true,
  position: 10,
});

/** What the form starts with for each way to say how much. */
const typedOf = (amount: PaymentRule["amount"], currency: string): string =>
  amount.kind === "percent"
    ? bpsToPercent(amount.percentBps)
    : amount.kind === "fixed"
      ? minorToDecimal(amount.amountMinor, currency)
      : "";

/** One rule's form; the same shape edits an existing rule and creates a new one. */
function RuleForm({
  rule,
  properties,
  currency,
  onDone,
}: {
  rule: PaymentRule;
  properties: PaymentRulesView["properties"];
  currency: string;
  onDone: () => void;
}) {
  const t = useTranslations("payments");
  const id = useId();
  const [r, setR] = useState(rule);
  const [typed, setTyped] = useState(() => typedOf(rule.amount, currency));
  const [pending, start] = useTransition();
  const kind = r.amount.kind;
  // basis points or minor units; null and undefined are "not a number yet"
  const value =
    kind === "remainder"
      ? 0
      : kind === "percent"
        ? percentToBps(typed)
        : decimalToMinor(typed, currency);
  const wrong = value == null || (kind === "percent" && value > 10_000);
  const take = (next: PaymentRule["amount"]) => {
    setR({ ...r, amount: next });
    setTyped(typedOf(next, currency));
  };
  const submit = () =>
    start(async () => {
      if (value == null) return;
      await savePaymentRule({
        id: r.id || undefined,
        name: r.name,
        trigger: r.trigger,
        offsetDays: r.offsetDays,
        amountKind: kind,
        amountValue: value,
        propertyIds: r.propertyIds,
        channels: r.channels,
        enabled: r.enabled,
        position: r.position,
      });
      onDone();
    });
  return (
    <div
      className="grid items-end gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-[2fr_1.4fr_1fr_1.4fr_1fr]"
      data-testid="payment-rule"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-name`}>{t("name")}</Label>
        <Input
          id={`${id}-name`}
          value={r.name}
          onChange={(e) => setR({ ...r, name: e.target.value })}
          placeholder={t("namePlaceholder")}
        />
      </div>
      <Select
        label={t("when")}
        value={r.trigger}
        onChange={(v) => setR({ ...r, trigger: v as PaymentRule["trigger"] })}
      >
        <option value="confirmation">{t("confirmation")}</option>
        <option value="before_arrival">{t("beforeArrival")}</option>
        <option value="after_arrival">{t("afterArrival")}</option>
      </Select>
      {r.trigger === "confirmation" ? (
        <span />
      ) : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-days`}>{t("days")}</Label>
          <Input
            id={`${id}-days`}
            type="number"
            min={0}
            value={String(r.offsetDays)}
            onChange={(e) => setR({ ...r, offsetDays: Number(e.target.value) })}
          />
        </div>
      )}
      <Select
        label={t("take")}
        value={kind}
        onChange={(v) =>
          take(
            v === "percent"
              ? { kind: "percent", percentBps: 3000 }
              : v === "fixed"
                ? { kind: "fixed", amountMinor: decimalToMinor("100", currency) ?? 0 }
                : { kind: "remainder" },
          )
        }
      >
        <option value="percent">{t("percent")}</option>
        <option value="fixed">{t("fixed")}</option>
        <option value="remainder">{t("remainder")}</option>
      </Select>
      {kind === "remainder" ? (
        <span />
      ) : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-value`}>
            {kind === "percent" ? "%" : t("valueIn", { currency })}
          </Label>
          <Input
            id={`${id}-value`}
            inputMode="decimal"
            value={typed}
            aria-invalid={wrong || undefined}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
      )}
      <div className="sm:col-span-5" role="group" aria-labelledby={`${id}-where`}>
        <span id={`${id}-where`} className="text-sm font-semibold text-foreground">
          {t("properties")}
        </span>
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-2 text-sm">
          <Label>
            <input
              type="checkbox"
              className="me-1.5 accent-accent"
              checked={r.propertyIds.length === 0}
              onChange={() => setR({ ...r, propertyIds: [] })}
            />
            {t("allProperties")}
          </Label>
          {properties.map((p) => (
            <Label key={p.id}>
              <input
                type="checkbox"
                className="me-1.5 accent-accent"
                checked={r.propertyIds.includes(p.id)}
                onChange={(e) =>
                  setR({
                    ...r,
                    propertyIds: e.target.checked
                      ? [...r.propertyIds, p.id]
                      : r.propertyIds.filter((x) => x !== p.id),
                  })
                }
              />
              {p.title}
            </Label>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-5">
        <Button onClick={submit} disabled={pending || wrong || r.name.trim() === ""} size="sm">
          {t("save")}
        </Button>
        <Button variant="ghost" size="sm" disabled={pending} onClick={onDone}>
          {t("cancel")}
        </Button>
        <Label className="ms-2">
          <input
            type="checkbox"
            className="me-1.5 accent-accent"
            checked={r.enabled}
            onChange={(e) => setR({ ...r, enabled: e.target.checked })}
          />
          {t("enabled")}
        </Label>
        {r.id ? (
          <Button
            variant="danger"
            size="sm"
            className="ms-auto"
            disabled={pending}
            onClick={() => start(async () => (await deletePaymentRule({ id: r.id }), onDone()))}
          >
            {t("remove")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The organisation's payment rules as the design lists them (board "Payment rules"): one row
 * per rule in the order they run, with when, which channels and properties, how much and
 * whether it is on. Editing opens the rule's form under its row; which one is in the address
 * (`editing`), so that the page can ask for the password before the form opens.
 */
export function RulesTable({
  view,
  editing,
}: {
  view: PaymentRulesView;
  /** The id of the rule whose form is open, or "new". */
  editing: string | null;
}) {
  const t = useTranslations("payments");
  const locale = useLocale();
  const router = useRouter();
  const [opening, open] = useTransition();
  const edit = (rule: string | null) =>
    open(() =>
      router.push(`/financials/payment-rules${rule ? `?edit=${rule}` : ""}`, { scroll: false }),
    );
  const done = () => edit(null);
  const when = (r: PaymentRule) =>
    r.trigger === "confirmation"
      ? t("whenConfirmed")
      : r.offsetDays === 0
        ? t("whenArrival")
        : t(r.trigger === "before_arrival" ? "whenBefore" : "whenAfter", { n: r.offsetDays });
  const channels = (r: PaymentRule) =>
    r.channels.length === 0
      ? t("all")
      : r.channels.map((c) => channelLabel(c, t("directShort"))).join(", ");
  const properties = (r: PaymentRule) =>
    r.propertyIds.length === 0
      ? t("all")
      : r.propertyIds
          .map((id) => view.properties.find((p) => p.id === id)?.title ?? "—")
          .join(", ");
  const amount = (r: PaymentRule) =>
    r.amount.kind === "percent"
      ? t("amountPercent", { pct: r.amount.percentBps / 100 })
      : r.amount.kind === "fixed"
        ? money(r.amount.amountMinor, view.currency, locale)
        : t("amountRemainder");
  return (
    <Card
      title={t("title")}
      description={t("order")}
      actions={
        <May do="payment:capture">
          {" "}
          <Button
            variant="secondary"
            size="sm"
            disabled={opening}
            onClick={() => edit("new")}
            data-testid="add-payment-rule"
          >
            + {t("add")}
          </Button>
        </May>
      }
    >
      <Table data-testid="payment-rules">
        <THead>
          <Tr className="hover:bg-transparent">
            <Th>{t("rule")}</Th>
            <Th>{t("when")}</Th>
            <Th>{t("channels")}</Th>
            <Th>{t("properties")}</Th>
            <Th>{t("amount")}</Th>
            <Th />
          </Tr>
        </THead>
        <TBody>
          {view.rules.length === 0 && editing !== "new" ? (
            <Tr>
              <Td colSpan={6} className="text-muted">
                {t("noRules")}
              </Td>
            </Tr>
          ) : null}
          {view.rules.map((r) => (
            <Fragment key={r.id}>
              <Tr data-testid="payment-rule-row" data-enabled={r.enabled ? "1" : "0"}>
                <Td className="font-semibold">{r.name}</Td>
                <Td>{when(r)}</Td>
                <Td>{channels(r)}</Td>
                <Td>{properties(r)}</Td>
                <Td>{amount(r)}</Td>
                <Td className="text-end whitespace-nowrap">
                  <Chip color={r.enabled ? "success" : "default"} size="sm">
                    {r.enabled ? t("on") : t("off")}
                  </Chip>
                  <May do="payment:capture">
                    {" "}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="ms-2"
                      disabled={opening}
                      onClick={() => edit(editing === r.id ? null : r.id)}
                    >
                      {t("edit")}
                    </Button>
                  </May>
                </Td>
              </Tr>
              {editing === r.id ? (
                <Tr className="hover:bg-transparent">
                  <Td colSpan={6} className="bg-surface-secondary">
                    <RuleForm
                      rule={r}
                      properties={view.properties}
                      currency={view.currency}
                      onDone={done}
                    />
                  </Td>
                </Tr>
              ) : null}
            </Fragment>
          ))}
          {editing === "new" ? (
            <Tr className="hover:bg-transparent">
              <Td colSpan={6} className="bg-surface-secondary">
                <RuleForm
                  rule={empty()}
                  properties={view.properties}
                  currency={view.currency}
                  onDone={done}
                />
              </Td>
            </Tr>
          ) : null}
        </TBody>
      </Table>
    </Card>
  );
}
