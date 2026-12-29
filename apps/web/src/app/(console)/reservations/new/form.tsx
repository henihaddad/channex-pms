"use client";

import { useActionState, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { createTranslator } from "next-intl";
import {
  createStaffBookingAction,
  findReturningGuestsAction,
  quoteStaffBookingAction,
  type StaffQuote,
} from "../reservations.actions";
import type { ReturningGuest } from "@/server/guests";
import { loadProperty } from "../../properties/[id]/property.actions";
import {
  Alert,
  Card,
  Checkbox,
  FieldError,
  Input,
  Label,
  LinkButton,
  Select,
  SubmitButton,
  Textarea,
  TextareaField,
  cn,
} from "@/components/ui";
import { controlClasses } from "@/components/ui/controls";
import { parseAmount } from "@pms/core";
import { priceText } from "@/components/calendar-price";
import { Dotted } from "@/components/dotted";
import { fold } from "@/lib/fold";
import { day, exactMoney, languageName, stay } from "@/lib/format";
import { placeName } from "@/lib/place";

type Tr = (key: string, values?: Record<string, string | number>) => string;
export interface Inventory {
  roomTypes: Array<{ id: string; title: string; maxOccupancy: number }>;
  ratePlans: Array<{ id: string; title: string; roomTypeId: string }>;
}

const wholeName = (g: { name: string; surname: string }) => `${g.name} ${g.surname}`.trim();
const nextDay = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const LANGUAGES = ["en", "pt", "fr", "es", "de", "it", "nl", "ar"] as const;

/** A count as typed, or the least it can be while the box is empty. */
const count = (text: string, least: number) => Math.max(least, Math.trunc(Number(text)) || 0);

/**
 * Staff booking (spec 08 §8.11, design canvas November 2026): where and when, the guest, price
 * and payment, with a summary that stays in view. Availability and price come from the same
 * check the create runs, and the price is the one the website would ask, fees and taxes in it.
 * The host may set their own rules aside, leave a fee off, or agree another total.
 */
export function StaffBookingForm({
  properties,
  initial = {},
  guest = null,
  initialInventory,
  messages,
  locale,
}: {
  properties: Array<{ id: string; title: string }>;
  /** The calendar's "new reservation here" and the palette's "for <guest>" arrive prefilled. */
  initial?: {
    propertyId?: string;
    roomTypeId?: string;
    unitId?: string;
    arrivalDate?: string;
    departureDate?: string;
    guest?: string;
  };
  /** The guest whose page this form was opened from. */
  guest?: ReturningGuest | null;
  /** The first property's rooms and rate plans, already loaded by the page. */
  initialInventory: Inventory;
  /** The `reservations.new` messages, ICU as written: plurals are formatted here. */
  messages: Record<string, string>;
  locale: string;
}) {
  const router = useRouter();
  const tr = useMemo(
    () =>
      createTranslator({
        locale,
        messages: { form: messages },
        namespace: "form",
      }) as unknown as Tr,
    [locale, messages],
  );
  const firstProperty =
    properties.find((p) => p.id === initial.propertyId)?.id ?? properties[0]?.id ?? "";
  const firstRoom =
    initialInventory.roomTypes.find((r) => r.id === initial.roomTypeId)?.id ??
    initialInventory.roomTypes[0]?.id ??
    "";
  const [propertyId, setPropertyId] = useState(firstProperty);
  const [inventory, setInventory] = useState<Inventory>(initialInventory);
  const [roomTypeId, setRoomTypeId] = useState(firstRoom);
  const [ratePlanId, setRatePlanId] = useState(
    initialInventory.ratePlans.find((r) => r.roomTypeId === firstRoom)?.id ?? "",
  );
  const [unitId, setUnitId] = useState(
    firstRoom === initial.roomTypeId ? (initial.unitId ?? "") : "",
  );
  const [arrival, setArrival] = useState(initial.arrivalDate ?? "");
  const [departure, setDeparture] = useState(initial.departureDate ?? "");
  const [adults, setAdults] = useState("2");
  const [children, setChildren] = useState("0");
  const [pets, setPets] = useState("0");
  const [fullName, setFullName] = useState(guest ? wholeName(guest) : (initial.guest ?? ""));
  const [email, setEmail] = useState(guest?.email ?? "");
  const [phone, setPhone] = useState(guest?.phone ?? "");
  const [language, setLanguage] = useState(guest?.language ?? "");
  const [total, setTotal] = useState("");
  const [waived, setWaived] = useState<string[]>([]);
  const [source, setSource] = useState("phone");
  const [payment, setPayment] = useState("later");
  const [note, setNote] = useState("");
  // unset until the host decides: then it follows whether there is an address to write to
  const [confirm, setConfirm] = useState<boolean | null>(null);
  const [ask, setAsk] = useState<boolean | null>(null);
  /** The rules the host agreed to set aside; other dates break other rules, and ask again. */
  const [setAside, setSetAside] = useState("");
  const [quote, setQuote] = useState<StaffQuote | null>(null);
  const asked = useRef(0);
  const [matches, setMatches] = useState<ReturningGuest[]>([]);
  const [active, setActive] = useState(-1);
  const [picked, setPicked] = useState<ReturningGuest | null>(guest);
  const [state, action, pending] = useActionState(createStaffBookingAction, {});
  const lookedUpInitial = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const optionId = (i: number) => `${listId}-opt-${i}`;

  // on a slow line people type before the page is ready: keep what is already in the fields
  useEffect(() => {
    const typed = new FormData(formRef.current ?? undefined);
    const fields = {
      arrivalDate: setArrival,
      departureDate: setDeparture,
      fullName: setFullName,
      email: setEmail,
      phone: setPhone,
    };
    const h = setTimeout(() => {
      for (const [name, set] of Object.entries(fields)) {
        const v = typed.get(name);
        if (typeof v === "string" && v !== "") set(v);
      }
    }, 0);
    return () => clearTimeout(h);
  }, []);

  // a different property: load its rooms (the first property's came with the page)
  const loadedFor = useRef(firstProperty);
  useEffect(() => {
    if (!propertyId || loadedFor.current === propertyId) return;
    loadedFor.current = propertyId;
    void loadProperty(propertyId).then((d) => {
      setInventory({ roomTypes: d.roomTypes, ratePlans: d.ratePlans });
      const rt = d.roomTypes[0]?.id ?? "";
      setRoomTypeId(rt);
      setUnitId("");
      setRatePlanId(d.ratePlans.find((r) => r.roomTypeId === rt)?.id ?? "");
    });
  }, [propertyId]);

  // the price and the availability check, as the create will see them
  const leftOff = waived.join(" ");
  useEffect(() => {
    const turn = ++asked.current;
    // a slow answer about the dates before must not replace the one about these
    const show = (q: StaffQuote | null) => {
      if (asked.current === turn) setQuote(q);
    };
    if (!propertyId || !roomTypeId || !ratePlanId || !arrival || !departure) {
      const h = setTimeout(() => show(null), 0);
      return () => clearTimeout(h);
    }
    const typed = total.trim() ? parseAmount(total, quote?.currency ?? "EUR") : null;
    const h = setTimeout(() => {
      void quoteStaffBookingAction({
        propertyId,
        roomTypeId,
        ratePlanId,
        arrivalDate: arrival,
        departureDate: departure,
        adults: count(adults, 1),
        children: count(children, 0),
        pets: count(pets, 0),
        waived: leftOff ? leftOff.split(" ") : [],
        totalMinor: typed,
      })
        .then(show)
        .catch(() => show(null));
    }, 250);
    return () => clearTimeout(h);
    // the currency only changes with the property, which re-quotes anyway
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    propertyId,
    roomTypeId,
    ratePlanId,
    arrival,
    departure,
    adults,
    children,
    pets,
    leftOff,
    total,
  ]);

  // returning guests: needs `booking:read_pii`; without it the box is a plain name field
  useEffect(() => {
    if (picked && fold(wholeName(picked)) === fold(fullName)) return;
    if (fold(fullName).length < 2) {
      const h = setTimeout(() => setMatches([]), 0);
      return () => clearTimeout(h);
    }
    const h = setTimeout(() => {
      void findReturningGuestsAction({ q: fullName })
        .then((rows) => {
          setMatches(rows);
          setActive(-1);
          if (!lookedUpInitial.current && initial.guest) {
            lookedUpInitial.current = true;
            const exact = rows.filter((r) => fold(wholeName(r)) === fold(initial.guest ?? ""));
            if (exact.length === 1) pick(exact[0]!);
          }
        })
        .catch(() => setMatches([]));
    }, 250);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullName]);

  useEffect(() => {
    if (state.bookingId) router.push(`/reservations/${state.bookingId}`);
  }, [state.bookingId, router]);
  // a failed create: the message sits next to the button and takes focus, so it is read
  useEffect(() => {
    if (state.error) errorRef.current?.focus();
  }, [state]);

  function pick(g: ReturningGuest) {
    setPicked(g);
    setMatches([]);
    setActive(-1);
    setFullName(wholeName(g));
    setEmail(g.email ?? "");
    setPhone(g.phone ?? "");
    setLanguage(g.language ?? "");
  }

  const property = properties.find((p) => p.id === propertyId);
  const roomType = inventory.roomTypes.find((r) => r.id === roomTypeId);
  const unavailable = quote !== null && quote.blocked.length > 0;
  const rooms = quote && !unavailable ? quote.rooms : [];
  const room = rooms.find((r) => r.id === unitId);
  const currency = quote?.currency ?? "EUR";
  const cur = (m: number) => exactMoney(m, currency, locale);
  const rules = quote && !unavailable ? quote.broken.join("\n") : "";
  const anyway = rules !== "" && setAside === rules;
  /** The figure typed does not even cover the fees and taxes left on. */
  const tooLow = quote !== null && !unavailable && total.trim() !== "" && quote.totalMinor === null;
  const reachable = email.trim() !== "";
  const byDefault = reachable && source !== "walk_in";
  const asksThem = quote?.asks === true && quote.plan.length > 0 && payment === "later";
  const uniform =
    quote && quote.nightly.length > 0
      ? quote.nightly.every((n) => n.amountMinor === quote.nightly[0]!.amountMinor)
      : false;
  const open = matches.length > 0;
  // somebody who is not wanted back: known as they are picked, or found by what was typed
  const despite = picked?.barred ? picked.guestId : state.unwanted?.person;
  const fieldError = (name: string) => state.fieldErrors?.[name];
  const section = "flex flex-col gap-4";
  const grid = "grid grid-cols-1 gap-4 sm:grid-cols-2";
  const dateInput = (
    name: string,
    label: string,
    value: string,
    set: (v: string) => void,
    min?: string,
  ) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`date-${name}`}>{label}</Label>
      <input
        id={`date-${name}`}
        data-testid={`date-${name}`}
        type="date"
        name={name}
        required
        value={value}
        min={min}
        onChange={(e) => set(e.target.value)}
        aria-invalid={fieldError(name) ? true : undefined}
        aria-describedby={fieldError(name) ? `date-${name}-err` : undefined}
        className={cn(controlClasses, "h-10.5 tabular-nums")}
      />
      {fieldError(name) ? (
        <FieldError id={`date-${name}-err`}>{fieldError(name)}</FieldError>
      ) : null}
    </div>
  );
  const numberInput = (name: string, label: string, value: string, set: (v: string) => void) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`field-${name}`}>{label}</Label>
      <Input
        id={`field-${name}`}
        name={name}
        type="number"
        inputMode="numeric"
        min={name === "adults" ? 1 : 0}
        value={value}
        onChange={(e) => set(e.target.value)}
        aria-invalid={fieldError(name) ? true : undefined}
      />
      {fieldError(name) ? <FieldError>{fieldError(name)}</FieldError> : null}
    </div>
  );

  return (
    <form
      ref={formRef}
      action={action}
      className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,27rem)]"
      data-testid="staff-booking-form"
    >
      <div className="flex min-w-0 flex-col gap-5">
        <Card title={tr("where")}>
          <div className={section}>
            <div className={grid}>
              <Select
                label={tr("property")}
                name="propertyId"
                value={propertyId}
                onChange={(v) => setPropertyId(v)}
              >
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </Select>
              <Select
                label={tr("room")}
                name="roomTypeId"
                value={roomTypeId}
                onChange={(v) => {
                  setRoomTypeId(v);
                  setUnitId("");
                  setRatePlanId(inventory.ratePlans.find((r) => r.roomTypeId === v)?.id ?? "");
                }}
              >
                {inventory.roomTypes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {tr("sleeps", { title: r.title, n: r.maxOccupancy })}
                  </option>
                ))}
              </Select>
              {dateInput("arrivalDate", tr("checkIn"), arrival, setArrival)}
              {dateInput(
                "departureDate",
                tr("checkOut"),
                departure,
                setDeparture,
                arrival ? nextDay(arrival) : undefined,
              )}
              <div className="grid grid-cols-3 gap-3 sm:col-span-2 sm:gap-4">
                {numberInput("adults", tr("adults"), adults, setAdults)}
                {numberInput("children", tr("children"), children, setChildren)}
                {numberInput("pets", tr("pets"), pets, setPets)}
              </div>
              {/* a type with several rooms: the guest can be promised one of them now */}
              {rooms.length > 0 ? (
                <Select
                  label={tr("roomNumber")}
                  name="unitId"
                  value={unitId}
                  onChange={(v) => setUnitId(v)}
                  description={tr("roomHint", { n: rooms.filter((r) => r.free).length })}
                  data-testid="new-room-number"
                >
                  <option value="">{tr("roomLater")}</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id} disabled={!r.free && r.id !== unitId}>
                      {r.free ? r.name : tr("roomTaken", { room: r.name })}
                    </option>
                  ))}
                </Select>
              ) : null}
            </div>
            {/* the availability answer is announced as it changes (WCAG 4.1.3) */}
            <div aria-live="polite" aria-atomic="true" className="empty:hidden">
              {quote ? (
                unavailable ? (
                  <Answer tone="warning" state="unavailable" title={tr("unavailable")}>
                    <Reasons list={quote.blocked} />
                  </Answer>
                ) : quote.typesIn ? (
                  <Answer tone="ok" state="types_in" title={tr("typesIn", { site: quote.typesIn })}>
                    {tr("typesInDetail")}
                  </Answer>
                ) : quote.broken.length > 0 ? (
                  <Answer tone="warning" state="rules" title={tr("broken")}>
                    <Reasons list={quote.broken} />
                  </Answer>
                ) : (
                  <Answer tone="ok" state="available" title={tr("available")}>
                    {tr("availableDetail", { nights: quote.nights })}
                    {quote.minStay ? ` · ${tr("minStay", { n: quote.minStay })}` : ""}
                    {" · "}
                    {tr("channelsClose")}
                  </Answer>
                )
              ) : null}
              {quote?.crowded && !unavailable ? (
                <p className="mt-2 text-sm text-warning-soft-foreground" data-testid="crowded">
                  {tr("crowded", quote.crowded)}
                </p>
              ) : null}
            </div>
            {rules ? (
              <Checkbox
                name="allowBroken"
                checked={anyway}
                onChange={(on) => setSetAside(on ? rules : "")}
                testId="book-anyway"
                className="-mt-1 font-semibold"
              >
                {tr("bookAnyway")}
              </Checkbox>
            ) : null}
          </div>
        </Card>

        <Card title={tr("guest")}>
          <div className={grid}>
            <div className="relative flex flex-col gap-1.5">
              <Label htmlFor="field-fullName">{tr("fullName")}</Label>
              {/* the ARIA 1.2 combobox: the list is owned by the input, Up/Down move, Enter picks, Esc closes */}
              <Input
                id="field-fullName"
                name="fullName"
                required
                autoComplete="off"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={open}
                aria-controls={listId}
                aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
                aria-describedby="field-fullName-hint"
                aria-invalid={fieldError("fullName") ? true : undefined}
                placeholder={tr("fullNameHint")}
                value={fullName}
                onChange={(e) => {
                  setFullName(e.target.value);
                  setPicked(null);
                }}
                onKeyDown={(e) => {
                  if (!open) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setActive((i) => (i + 1) % matches.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setActive((i) => (i <= 0 ? matches.length - 1 : i - 1));
                  } else if (e.key === "Enter" && active >= 0) {
                    e.preventDefault();
                    pick(matches[active]!);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setMatches([]);
                    setActive(-1);
                  }
                }}
                onBlur={() => {
                  setMatches([]);
                  setActive(-1);
                }}
              />
              <span id="field-fullName-hint" className="sr-only">
                {tr("fullNameHint")}
              </span>
              {fieldError("fullName") ? <FieldError>{fieldError("fullName")}</FieldError> : null}
              {picked ? (
                <span className="text-xs text-muted" data-testid="returning-guest">
                  <input type="hidden" name="guestId" value={picked.guestId} />
                  <Dotted parts={[tr("returning"), picked.line]} />
                </span>
              ) : null}
              {picked?.barred ? (
                <div
                  className="rounded-control bg-danger-soft px-3 py-2 text-sm text-danger-soft-foreground"
                  data-testid="picked-unwanted"
                >
                  <strong className="block">{tr("unwanted")}</strong>
                  <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                    {picked.barred}
                  </p>
                </div>
              ) : null}
              <ul
                id={listId}
                role="listbox"
                aria-label={tr("returningList")}
                hidden={!open}
                className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-control border border-border bg-surface shadow-float"
              >
                {matches.map((g, i) => (
                  <li
                    key={g.guestId}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    // keep focus in the input: the pick happens before the blur closes the list
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(g);
                    }}
                    onMouseEnter={() => setActive(i)}
                    className={cn(
                      "flex cursor-pointer flex-col px-3.5 py-2 text-start text-sm",
                      i === active ? "bg-selected" : "hover:bg-default",
                    )}
                  >
                    <span className="flex items-baseline justify-between gap-2 font-semibold">
                      <bdi className="min-w-0 truncate">{wholeName(g)}</bdi>
                      {g.barred ? (
                        <span className="shrink-0 text-xs text-danger">{tr("unwanted")}</span>
                      ) : null}
                    </span>
                    <span className="text-xs text-muted">
                      <Dotted parts={[g.email, g.line]} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="field-email">{tr("email")}</Label>
              <Input
                id="field-email"
                name="email"
                type="email"
                autoComplete="off"
                spellCheck={false}
                placeholder="guest@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="field-phone">{tr("phone")}</Label>
              <Input
                id="field-phone"
                name="phone"
                type="tel"
                autoComplete="off"
                placeholder="+351 …"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </div>
            <Select
              label={tr("language")}
              name="language"
              value={language}
              onChange={(v) => setLanguage(v)}
            >
              <option value="">{tr("languageUnknown")}</option>
              {LANGUAGES.map((code) => (
                <option key={code} value={code}>
                  {languageName(code, locale)}
                </option>
              ))}
            </Select>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="field-expectedAt">{tr("expectedAt")}</Label>
              <Input
                id="field-expectedAt"
                name="expectedAt"
                type="time"
                className="tabular-nums"
                aria-invalid={fieldError("expectedAt") ? true : undefined}
                aria-describedby={fieldError("expectedAt") ? "field-expectedAt-err" : undefined}
              />
              {fieldError("expectedAt") ? (
                <FieldError id="field-expectedAt-err">{fieldError("expectedAt")}</FieldError>
              ) : null}
            </div>
            <TextareaField
              label={tr("askedFor")}
              name="askedFor"
              rows={2}
              maxLength={2000}
              placeholder={tr("askedForHint")}
              description={tr("askedForWho")}
            />
          </div>
        </Card>

        <Card title={tr("price")}>
          <div className={section}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Select
                label={tr("ratePlan")}
                name="ratePlanId"
                value={ratePlanId}
                onChange={(v) => setRatePlanId(v)}
              >
                {inventory.ratePlans
                  .filter((r) => r.roomTypeId === roomTypeId)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                    </option>
                  ))}
              </Select>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="field-total">
                  {quote?.currency ? tr("total", { currency: quote.currency }) : tr("totalLabel")}
                </Label>
                <Input
                  id="field-total"
                  name="total"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={
                    quote?.totalMinor != null && !total.trim()
                      ? priceText(quote.totalMinor, quote.currency)
                      : quote?.listMinor != null
                        ? priceText(quote.listMinor, quote.currency)
                        : ""
                  }
                  value={total}
                  onChange={(e) => setTotal(e.target.value)}
                  aria-describedby="field-total-hint"
                  aria-invalid={tooLow || fieldError("total") ? true : undefined}
                />
                {tooLow ? (
                  <FieldError id="field-total-hint">
                    {tr("totalTooLow", { least: cur(quote.leastMinor) })}
                  </FieldError>
                ) : fieldError("total") ? (
                  <FieldError id="field-total-hint">{fieldError("total")}</FieldError>
                ) : (
                  <span id="field-total-hint" className="text-xs text-muted">
                    {tr("totalHint")}
                  </span>
                )}
              </div>
              <Select label={tr("source")} name="source" value={source} onChange={setSource}>
                <option value="phone">{tr("sourcePhone")}</option>
                <option value="walk_in">{tr("sourceWalkIn")}</option>
                <option value="direct">{tr("sourceDirect")}</option>
                <option value="staff">{tr("sourceStaff")}</option>
              </Select>
            </div>
            {quote && quote.charges.length > 0 ? (
              <fieldset className="flex flex-col gap-2" data-testid="charges">
                <legend className="text-sm font-semibold">{tr("charges")}</legend>
                <p className="text-xs text-muted">{tr("chargesHint")}</p>
                <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
                  {quote.charges.map((x) => {
                    const off = waived.includes(x.id);
                    return (
                      <Checkbox
                        key={x.id}
                        checked={!off}
                        onChange={(on) =>
                          setWaived((all) =>
                            on ? all.filter((id) => id !== x.id) : [...all, x.id],
                          )
                        }
                        testId={`charge-${x.id}`}
                        className="pointer-coarse:min-h-11"
                      >
                        <span className={off ? "text-muted line-through" : undefined}>
                          {x.label} <span className="tabular-nums">· {cur(x.amountMinor)}</span>
                        </span>
                      </Checkbox>
                    );
                  })}
                </div>
              </fieldset>
            ) : null}
            {waived.map((id) => (
              <input key={id} type="hidden" name="waived" value={id} />
            ))}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Select label={tr("payment")} name="payment" value={payment} onChange={setPayment}>
                <option value="later">{tr("payLater")}</option>
                <option value="card">{tr("payCard")}</option>
                <option value="cash">{tr("payCash")}</option>
                <option value="bank_transfer">{tr("payTransfer")}</option>
              </Select>
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-semibold">{tr("writeGuest")}</legend>
              {reachable ? (
                <>
                  <Checkbox
                    name="confirm"
                    checked={confirm ?? byDefault}
                    onChange={setConfirm}
                    testId="send-confirmation"
                    className="pointer-coarse:min-h-11"
                  >
                    {tr("confirm")}
                  </Checkbox>
                  {asksThem ? (
                    <Checkbox
                      name="askGuest"
                      checked={ask ?? byDefault}
                      onChange={setAsk}
                      testId="ask-guest"
                      className="pointer-coarse:min-h-11"
                    >
                      {tr("askGuest")}
                    </Checkbox>
                  ) : null}
                </>
              ) : (
                <p className="text-xs text-muted">{tr("needsEmail")}</p>
              )}
            </fieldset>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="field-note">{tr("note")}</Label>
              <Textarea
                id="field-note"
                name="note"
                rows={2}
                placeholder={tr("noteHint")}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          </div>
        </Card>
      </div>

      <Card title={tr("summary")} className="lg:sticky lg:top-20">
        <div className="flex flex-col gap-4 text-sm">
          <p>
            <strong className="block">
              {placeName(property?.title ?? "", roomType?.title)}
              {room ? ` · ${room.name}` : ""}
            </strong>
            {arrival && departure && arrival < departure ? (
              <span className="text-xs text-muted">
                {stay(arrival, departure, locale)}
                {quote ? ` · ${tr("nights", { n: quote.nights })}` : ""} ·{" "}
                {tr("adultsN", { n: Number(adults) || 0 })}
              </span>
            ) : (
              <span className="text-xs text-muted">{tr("pickDates")}</span>
            )}
          </p>
          {quote && quote.totalMinor !== null ? (
            <div className="flex flex-col gap-3" data-testid="summary">
              <dl className="flex flex-col">
                {quote.rows.map((r) => (
                  <Row key={r.key} label={r.label} amount={cur(r.minor)} />
                ))}
                <Row label={tr("totalLabel")} amount={cur(quote.totalMinor)} strong />
              </dl>
              {quote.vatNote ? <p className="-mt-1 text-xs text-muted">{quote.vatNote}</p> : null}
              {quote.listMinor !== null && quote.listMinor !== quote.totalMinor ? (
                <p className="-mt-1 text-xs text-muted" data-testid="list-price">
                  {tr("listPrice", { amount: cur(quote.listMinor) })}
                </p>
              ) : null}
              {uniform ? null : (
                <details>
                  <summary className="w-fit cursor-pointer text-xs font-semibold text-accent select-none">
                    {tr("eachNight")}
                  </summary>
                  <dl className="mt-1 flex flex-col">
                    {quote.nightly.map((n) => (
                      <Row key={n.date} label={day(n.date, locale)} amount={cur(n.amountMinor)} />
                    ))}
                  </dl>
                </details>
              )}
              <div className="border-t border-border pt-3" data-testid="plan">
                <p className="font-semibold">{tr("howTheyPay")}</p>
                {payment !== "later" ? (
                  <p className="mt-1 text-xs text-muted">
                    {tr("allPaid", { amount: cur(quote.totalMinor) })}
                  </p>
                ) : quote.plan.length > 0 ? (
                  <dl className="mt-1 flex flex-col">
                    {quote.plan.map((r) => (
                      <Row key={r.key} label={r.label} amount={cur(r.minor)} />
                    ))}
                  </dl>
                ) : (
                  <p className="mt-1 text-xs text-muted">{tr("nothingPlanned")}</p>
                )}
                {quote.depositNote ? (
                  <p className="mt-2 text-xs text-muted" data-testid="plan-deposit">
                    {quote.depositNote}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
          {state.error ? (
            <Alert ref={errorRef} tabIndex={-1} data-testid="create-error">
              {state.error}
              {state.unwanted ? (
                <p
                  dir="auto"
                  className="mt-1 whitespace-pre-wrap wrap-anywhere"
                  data-testid="unwanted"
                >
                  {state.unwanted.why}
                </p>
              ) : null}
              {state.reasons?.length ? (
                <ul className="mt-1 list-disc ps-4">
                  {state.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              ) : null}
            </Alert>
          ) : null}
          {despite ? <input type="hidden" name="despite" value={despite} /> : null}
          <SubmitButton
            size="lg"
            fullWidth
            disabled={pending || unavailable || tooLow || (rules !== "" && !anyway)}
            pendingLabel={tr("creating")}
            testId="create-booking"
          >
            {tr(despite ? "createAnyway" : "create")}
          </SubmitButton>
          {unavailable || (rules !== "" && !anyway) ? (
            <p className="-mt-2 text-xs text-muted">
              {tr(unavailable ? "pickOtherDates" : "tickAnyway")}
            </p>
          ) : null}
          <LinkButton href="/reservations" fullWidth>
            {tr("cancel")}
          </LinkButton>
          <p className="text-xs text-muted">{tr("sideEffects")}</p>
        </div>
      </Card>
    </form>
  );
}

/** What the check says about the dates, in a box that stands out without shouting. */
function Answer({
  tone,
  state,
  title,
  children,
}: {
  tone: "ok" | "warning";
  state: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "rounded-control border px-4 py-3 text-sm",
        tone === "ok"
          ? "border-accent/30 bg-accent-soft/50 text-accent-soft-foreground"
          : "border-warning/30 bg-warning-soft text-warning-soft-foreground",
      )}
      data-testid="availability"
      data-state={state}
    >
      <strong>{title}</strong> {children}
    </div>
  );
}

const Reasons = ({ list }: { list: readonly string[] }) => (
  <ul className="mt-1 list-disc ps-4">
    {list.map((r) => (
      <li key={r}>{r}</li>
    ))}
  </ul>
);

const Row = ({ label, amount, strong }: { label: string; amount: string; strong?: boolean }) => (
  <div
    className={cn(
      "flex justify-between gap-4 py-1.5",
      strong && "mt-1 border-t border-border pt-3 font-bold",
    )}
  >
    <dt className="min-w-0">{label}</dt>
    <dd className="shrink-0 tabular-nums">
      <bdi dir="ltr">{amount}</bdi>
    </dd>
  </div>
);
