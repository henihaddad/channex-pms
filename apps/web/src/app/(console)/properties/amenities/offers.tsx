"use client";

import { useOptimistic, useState } from "react";
import { useTranslations } from "next-intl";
import { AMENITY_GROUPS, amenityKey, distinctAmenities, type AmenityGroup } from "@pms/core";
import Link from "@/components/link";
import { Button, Card, Chip, Dialog, Input, cn } from "@/components/ui";
import { useChange, type Change } from "@/components/use-change";
import { amenityName } from "@/lib/amenities";
import { saveAmenitiesAction } from "../properties.actions";

interface Place {
  id: string;
  title: string;
  amenities: string[];
}

/** Every place with what it offers, each changed in a panel at the side. */
export function Offers({ places, mayChange }: { places: Place[]; mayChange: boolean }) {
  const t = useTranslations("offers");
  const { toast, busy, change } = useChange();
  const [open, setOpen] = useState<Place | null>(null);
  const [shown, setShown] = useOptimistic(places, (all, next: Place) =>
    all.map((p) => (p.id === next.id ? next : p)),
  );
  return (
    <>
      <ul className="grid gap-4 lg:grid-cols-2" data-testid="offers">
        {shown.map((p) => (
          <li key={p.id} className="grid min-w-0">
            <Offer place={p} onChange={mayChange ? () => setOpen(p) : null} />
          </li>
        ))}
      </ul>
      {open ? (
        <Editor
          key={open.id}
          place={open}
          busy={busy}
          change={change}
          onShow={setShown}
          onClose={() => setOpen(null)}
          title={t("of", { place: open.title })}
        />
      ) : null}
      {toast}
    </>
  );
}

function Offer({ place, onChange }: { place: Place; onChange: (() => void) | null }) {
  const t = useTranslations("offers");
  const ta = useTranslations("amenities");
  const names = distinctAmenities(place.amenities).map((a) => amenityName(a, ta));
  return (
    <Card
      data-testid="offer"
      data-place={place.title}
      title={
        <Link href={`/properties/${place.id}`} className="hover:underline">
          <bdi>{place.title}</bdi>
        </Link>
      }
      actions={
        onChange ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={onChange}
            aria-label={t("changeOf", { place: place.title })}
            data-testid="offer-change"
          >
            {t("change")}
          </Button>
        ) : null
      }
    >
      {names.length === 0 ? (
        <p className="text-sm text-muted">{t("none")}</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {names.map((name) => (
            <li key={name}>
              <Chip>
                <bdi>{name}</bdi>
              </Chip>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** One list to tick, by where things are, and what only this place has in the host's own words. */
function Editor({
  place,
  busy,
  change,
  onShow,
  onClose,
  title,
}: {
  place: Place;
  busy: boolean;
  change: Change;
  onShow: (next: Place) => void;
  onClose: () => void;
  title: string;
}) {
  const t = useTranslations("offers");
  const ta = useTranslations("amenities");
  const had = distinctAmenities(place.amenities);
  const [picked, setPicked] = useState<string[]>(() => had.map((a) => amenityKey(a) ?? a.trim()));
  const [own, setOwn] = useState("");
  const [q, setQ] = useState("");
  const wanted = q.trim().toLowerCase();
  const flip = (key: string) =>
    setPicked((now) => (now.includes(key) ? now.filter((k) => k !== key) : [...now, key]));
  const add = () => {
    const said = own.trim();
    if (said === "") return;
    const key = amenityKey(said) ?? said;
    setPicked((now) => (now.includes(key) ? now : [...now, key]));
    setOwn("");
  };
  const only = picked.filter((p) => !amenityKey(p));
  const save = () => {
    const amenities = own.trim() ? [...picked, own.trim()] : picked;
    const next = { ...place, amenities };
    change(
      () => saveAmenitiesAction({ propertyId: place.id, amenities }),
      t("saved", { place: place.title }),
      {
        back: () => saveAmenitiesAction({ propertyId: place.id, amenities: place.amenities }),
        meanwhile: () => onShow(next),
      },
    );
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      placement="side"
      testId="offer-editor"
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button onClick={save} disabled={busy} data-testid="offer-save">
            {t("save", { n: picked.length })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("find")}
          aria-label={t("find")}
        />
        {(Object.keys(AMENITY_GROUPS) as AmenityGroup[]).map((group) => {
          const items = AMENITY_GROUPS[group].filter((k) => ta(k).toLowerCase().includes(wanted));
          if (items.length === 0) return null;
          return (
            <fieldset key={group} className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-semibold">{t(`group.${group}`)}</legend>
              <div className="flex flex-wrap gap-2">
                {items.map((k) => (
                  <Pick key={k} on={picked.includes(k)} onFlip={() => flip(k)} name={k}>
                    {ta(k)}
                  </Pick>
                ))}
              </div>
            </fieldset>
          );
        })}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-semibold">{t("own")}</legend>
          {only.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {only.map((k) => (
                <Pick key={k} on onFlip={() => flip(k)} name={k}>
                  <bdi>{k}</bdi>
                </Pick>
              ))}
            </div>
          ) : null}
          <div className="flex gap-2">
            <Input
              value={own}
              onChange={(e) => setOwn(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                add();
              }}
              maxLength={80}
              dir={own === "" ? undefined : "auto"}
              placeholder={t("ownExample")}
              aria-label={t("own")}
              data-testid="offer-own"
            />
            <Button variant="secondary" onClick={add} disabled={own.trim() === ""}>
              {t("add")}
            </Button>
          </div>
        </fieldset>
      </div>
    </Dialog>
  );
}

function Pick({
  on,
  onFlip,
  name,
  children,
}: {
  on: boolean;
  onFlip: () => void;
  name: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onFlip}
      data-pick={name}
      className={cn(
        "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-sm pointer-coarse:min-h-11",
        on
          ? "border-accent bg-accent-soft font-semibold text-accent-soft-foreground"
          : "border-border-control bg-surface text-foreground hover:bg-default",
      )}
    >
      {on ? <span aria-hidden="true">✓</span> : null}
      <span>{children}</span>
    </button>
  );
}
