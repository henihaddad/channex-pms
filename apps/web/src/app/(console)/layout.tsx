import { PhoneKeeper } from "@/components/phone-keeper";
import { SessionKeepAlive } from "@/components/session-keep-alive";
import type React from "react";
import { PERMISSIONS } from "@pms/authz";
import { Doors } from "@/components/doors";
import Link from "@/components/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { LOCALES } from "@/i18n/request";
import { currentOrgId, currentSession } from "@/server/session";
import { inboxBadge } from "@/server/inbox-badge";
import { reservationBadges } from "@/server/reservation-badges";
import { consoleContext } from "@/server/console-context";
import { currentRoleKey, currentUserProfile, memberships } from "@/server/auth-flows";
import { logoutAction } from "../(auth)/auth.actions";
import { setLocaleAction, switchOrgAction } from "./shell.actions";
import { Logo } from "@/components/logo";
import { Alert, LinkButton, type PaletteItem } from "@/components/ui";
import { ConsoleHotkeys } from "@/components/ui/hotkeys";
import { paletteSearch } from "./palette.actions";
import { ConfirmedNotice } from "./confirmed-notice";
import { ConsoleShell, type NavSectionDef } from "./console-shell";
import { BellLink, HeaderMenu, MenuButton, MenuLink } from "./header-menus";
import { navIcons } from "./nav-icons";
import { APP_VIEWPORT, asApp } from "@/lib/as-app";
import { clock, longDate } from "@/lib/format";
import { closedDoors, menuFor, opens, SETTINGS } from "@/lib/console-map";
import { myRights } from "@/server/my-rights";
import { phoneKey, whoIs } from "@/server/phone";

export const viewport = APP_VIEWPORT;

export async function generateMetadata() {
  return asApp(`/app.webmanifest?lang=${await getLocale()}`);
}

/**
 * The console shell (design canvas, November 2026). Ten destinations in one
 * flat list that never folds, Settings and the account at the foot of the
 * rail, the pages inside a section as tabs, and the one search a manager
 * reaches for in the header. Everybody sees what opens for them and nothing
 * else (spec 02 §2.4a). The bridge rail along the top is the brand's one
 * device.
 */
export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const session = await currentSession();
  if (!session) redirect("/login");
  const orgId = await currentOrgId();
  // every read below is independent of the others: one round of parallel transactions
  const [
    badge,
    resBadges,
    cx,
    orgs,
    me,
    ownRole,
    rights,
    locale,
    t,
    tb,
    to,
    t2,
    ti,
    top,
    to2,
    tpay,
    tch,
    tprop,
    tfin,
    tsp,
    topp,
    tcal,
    tauto,
    tcp,
    tdb,
    tq,
    tbrief,
    tphone,
    tauth,
    publicKey,
  ] = await Promise.all([
    orgId ? inboxBadge(orgId, session.userId) : { waiting: 0, breaching: 0, reviewsToAnswer: 0 },
    reservationBadges(orgId),
    orgId ? consoleContext(orgId) : null,
    memberships(session.userId),
    currentUserProfile(session.userId),
    orgId ? currentRoleKey(session.userId, orgId) : null,
    myRights(),
    getLocale(),
    getTranslations("nav"),
    getTranslations("billing"),
    getTranslations("ops"),
    getTranslations("reservations"),
    getTranslations("inbox"),
    getTranslations("operations"),
    getTranslations("owners"),
    getTranslations("payments"),
    getTranslations("channels"),
    getTranslations("properties"),
    getTranslations("financials"),
    getTranslations("smartPricing"),
    getTranslations("opportunities"),
    getTranslations("calendar"),
    getTranslations("autopilot"),
    getTranslations("channelPrices"),
    getTranslations("doubleBookings"),
    getTranslations("quotes"),
    getTranslations("brief"),
    getTranslations("phone"),
    getTranslations("auth"),
    phoneKey(),
  ]);
  const org = orgs.find((o) => o.orgId === orgId) ?? orgs[0];
  // the role in the org from the cookie came with the rest; only a fallback org needs its own read
  const roleKey =
    org && org.orgId === orgId
      ? ownRole
      : org
        ? await currentRoleKey(session.userId, org.orgId)
        : null;

  const everySection: NavSectionDef[] = [
    {
      item: { href: "/", label: t("dashboard") },
      tabs: [
        { href: "/opportunities", label: topp("title") },
        { href: "/brief", label: tbrief("title") },
        { href: "/phone", label: tphone("title") },
      ],
    },
    {
      item: {
        href: "/inbox",
        label: t("inbox"),
        badge: badge.waiting,
        alert: badge.breaching > 0,
        badgeLabel:
          badge.breaching > 0
            ? t("inboxBadgeLate", { n: badge.waiting, late: badge.breaching })
            : t("inboxBadge", { n: badge.waiting }),
        testId: "nav-inbox",
      },
      firstTab: t("tabs.conversations"),
      tabs: [
        { href: "/inbox/autopilot", label: tauto("title") },
        { href: "/inbox/automation", label: ti("automation") },
        { href: "/inbox/templates", label: ti("templates") },
        { href: "/reviews", label: t("reviews"), count: badge.reviewsToAnswer },
        { href: "/inbox/kpi", label: ti("kpi") },
      ],
    },
    {
      item: { href: "/calendar", label: t("calendar") },
      tabs: [
        { href: "/calendar/smart-pricing", label: tsp("title") },
        { href: "/calendar/settings", label: tcal("settings.title") },
      ],
    },
    {
      item: {
        href: "/reservations",
        label: t("reservations"),
        // somebody stands without a bed: the one thing about reservations that cannot wait
        ...(resBadges.booked2 > 0
          ? {
              badge: resBadges.booked2,
              alert: true,
              badgeLabel: tdb("badge", { n: resBadges.booked2 }),
            }
          : {}),
      },
      firstTab: t("tabs.all"),
      // Front desk (hotel-kind only, spec 08 §8.10) is reached from Check-in, not a tab of its own.
      tabs: [
        // only there while there is one: it is a page nobody should need
        ...(resBadges.hasDoubles
          ? [
              {
                href: "/reservations/double-bookings",
                label: tdb("title"),
                count: resBadges.booked2 || undefined,
              },
            ]
          : []),
        { href: "/reservations/check-in", label: t2("tabs.checkIn") },
        // no count: a quote waits for the guest, not for anybody here
        { href: "/reservations/quotes", label: tq("title") },
        { href: "/reservations/guests", label: t2("tabs.guests") },
        {
          href: "/reservations/requests",
          label: t2("tabs.requests"),
          count: resBadges.requests || undefined,
        },
        {
          href: "/reservations/extras",
          label: t2("tabs.extras"),
          count: resBadges.extras || undefined,
        },
        {
          href: "/reservations/unmapped",
          label: t2("unmappedQueue"),
          count: resBadges.needsRoom || undefined,
        },
      ],
    },
    {
      item: { href: "/operations", label: t("operations") },
      firstTab: t("tabs.turnovers"),
      tabs: [
        { href: "/operations/cleaners", label: t("tabs.cleaners") },
        { href: "/maintenance", label: top("board.tabIssues") },
        { href: "/operations/crews", label: top("board.tabTeam") },
        { href: "/operations/blocks", label: top("blocks") },
      ],
    },
    {
      item: { href: "/properties", label: t("properties") },
      tabs: [
        { href: "/properties/rooms", label: tprop("tabs.rooms") },
        { href: "/properties/rate-plans", label: tprop("tabs.plans") },
        { href: "/properties/amenities", label: tprop("tabs.amenities") },
        { href: "/properties/combined", label: t("tabs.combined") },
      ],
    },
    {
      item: { href: "/channels", label: t("channels") },
      firstTab: t("tabs.connections"),
      tabs: [
        { href: "/channels/prices", label: tcp("tab") },
        { href: "/channels/rooms", label: tch("board.roomsTab") },
        { href: "/channels/calendars", label: t("tabs.calendarLinks") },
        { href: "/booking-engine", label: t("bookingEngine") },
        { href: "/sync-health", label: t("syncHealth") },
      ],
    },
    {
      item: { href: "/financials", label: t("financials") },
      firstTab: t("tabs.overview"),
      tabs: [
        { href: "/financials/transactions", label: tfin("transactions") },
        { href: "/financials/payment-rules", label: tpay("title") },
        { href: "/owners/payouts", label: to2("payouts") },
        { href: "/owners/expenses", label: to2("expenses") },
      ],
    },
    {
      item: { href: "/owners", label: t("owners") },
      firstTab: to2("title"),
      tabs: [{ href: "/owners/statements", label: to2("statements") }],
    },
    {
      item: { href: "/reports", label: t("reports") },
      firstTab: t("tabs.overview"),
      tabs: [{ href: "/alerts", label: t("alerts") }],
    },
  ];
  const sections = menuFor(rights, everySection);
  const footerSections: NavSectionDef[] = SETTINGS.some((page) => opens(rights, page))
    ? [
        {
          item: {
            href: "/settings",
            label: t("settings"),
            testId: "nav-settings",
          },
          // the settings pages are a left sub-nav inside the section (settings/layout.tsx)
          tabs: [],
        },
      ]
    : [];

  const nameParts = (me?.name ?? "").trim().split(/\s+/).filter(Boolean);
  // "Heni H.": first name and the initial of the last, as the design writes it
  const shortName =
    nameParts.length > 1
      ? `${nameParts[0]} ${nameParts[nameParts.length - 1]![0]}.`
      : (nameParts[0] ?? "");
  const initials = (me?.name ?? "?")
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();

  // the parts of the frame have keys: React sends a large one on its own, and in development it
  // then takes it for a list item without a key, on every page
  const brand = (
    <div key="brand" className="px-5 pt-5 pb-3">
      <Link href="/" className="inline-flex text-foreground" aria-label="OTAbridge">
        <Logo size={28} />
      </Link>
      <div className="bridge-rail mt-4 h-px w-full opacity-60" />
      {org ? (
        <p className="mt-3 truncate text-xs font-semibold text-muted" data-testid="org-name">
          {org.name}
        </p>
      ) : null}
    </div>
  );

  const roleLabel = roleKey ? t(`roles.${roleKey}` as never) : null;
  const footer = (
    <details key="account" className="group relative" data-menu>
      <summary
        className="flex cursor-pointer list-none items-center gap-2.5 rounded-[10px] px-3 py-2.25 text-rail-foreground hover:bg-surface-secondary [&::-webkit-details-marker]:hidden"
        data-testid="account-menu"
      >
        <span className="grid h-6.5 w-6.5 shrink-0 place-items-center rounded-full bg-linear-to-br from-[#34d399] to-[#22d3ee] text-[11px] font-bold text-[#0b1020]">
          {initials}
        </span>
        <span className="min-w-0 flex-1 text-sm leading-tight font-medium">
          <span className="block truncate">
            <bdi>{shortName}</bdi>
          </span>
          <span className="block truncate text-[11px] font-normal text-muted">
            {[roleLabel, org?.name].filter(Boolean).join(" · ")}
          </span>
        </span>
      </summary>
      <div className="absolute start-0 end-0 bottom-full mb-1 flex flex-col rounded-xl border border-border bg-surface p-1 text-sm shadow-float">
        <Link
          href="/account"
          className="rounded-lg px-3 py-2 text-foreground hover:bg-default"
          data-testid="account-link"
        >
          {t("account")}
        </Link>
        {cx?.isOperator ? (
          <Link
            href="/ops"
            className="rounded-lg px-3 py-2 text-foreground hover:bg-default"
            data-testid="ops-link"
          >
            {to("title")}
          </Link>
        ) : null}
        {orgs.length > 1 ? (
          <form
            action={switchOrgAction}
            aria-label={t("switchOrg")}
            className="mb-1 flex max-h-60 flex-col overflow-y-auto border-b border-border pb-1"
            data-testid="switch-org"
          >
            <span className="px-3 pt-1.5 pb-1 text-xs text-muted">{t("switchOrg")}</span>
            {orgs.map((o) => (
              <button
                key={o.orgId}
                type="submit"
                name="org"
                value={o.orgId}
                aria-current={o.orgId === org?.orgId ? "true" : undefined}
                className="rounded-lg px-3 py-2 text-start text-foreground hover:bg-default aria-[current=true]:font-semibold aria-[current=true]:text-accent"
              >
                <bdi>{o.name}</bdi>
              </button>
            ))}
          </form>
        ) : null}
        {/* the header that has the languages is not there on a phone */}
        <form
          action={setLocaleAction}
          className="flex flex-wrap gap-1 px-2 py-1.5 lg:hidden"
          aria-label={t("language")}
          data-testid="drawer-languages"
        >
          {LOCALES.map((l) => (
            <button
              key={l}
              type="submit"
              name="locale"
              value={l}
              lang={l}
              aria-pressed={l === locale}
              className="min-h-10 rounded-full border border-border-control px-3 text-foreground hover:bg-default aria-pressed:border-accent aria-pressed:font-semibold aria-pressed:text-accent"
            >
              {t(`languages.${l}`)}
            </button>
          ))}
        </form>
        <form action={logoutAction}>
          <button
            type="submit"
            className="w-full rounded-lg px-3 py-2 text-start text-foreground hover:bg-default"
            data-testid="sign-out"
          >
            {t("signOut")}
          </button>
        </form>
      </div>
    </details>
  );

  const search = rights.may("booking:read") ? (
    <form
      key="search"
      action="/reservations"
      method="get"
      role="search"
      className="relative min-w-0 flex-[0_1_460px]"
    >
      <span className="pointer-events-none absolute inset-y-0 start-3.5 flex items-center text-muted">
        {navIcons.search}
      </span>
      <input
        type="search"
        name="q"
        placeholder={t("searchPlaceholder")}
        aria-label={t("search")}
        data-testid="global-search"
        className="h-9.5 w-full rounded-full border border-border-control bg-background ps-10 pe-13 text-sm text-foreground placeholder:text-muted focus:border-accent"
      />
      <kbd
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 end-3 my-auto h-5.5 rounded-md border border-border bg-surface px-1.5 font-sans text-[11px] leading-5 font-semibold text-muted"
      >
        {t("searchHint")}
      </kbd>
    </form>
  ) : null;

  const bell = opens(rights, "/alerts") ? (
    <BellLink key="bell" href="/alerts" count={badge.breaching} label={t("activity")} />
  ) : null;
  const actions = (
    <>
      <HeaderMenu label={t("help")} testId="help-menu">
        <MenuLink
          href="https://github.com/henihaddad/channex-pms/blob/main/docs/operate.md"
          external
          testId="help-link"
        >
          {t("operateGuide")}
        </MenuLink>
        {opens(rights, "/settings/support") ? (
          <MenuLink href="/settings/support">{t("contactSupport")}</MenuLink>
        ) : null}
        <MenuLink href="/shortcuts" hint="?">
          {t("shortcuts.title")}
        </MenuLink>
      </HeaderMenu>
      <HeaderMenu
        label={locale.toUpperCase()}
        ariaLabel={t("languageMenu", { name: t(`languages.${locale}` as never) })}
        testId="language-menu"
      >
        <form action={setLocaleAction} className="flex flex-col">
          {LOCALES.map((l) => (
            <MenuButton key={l} name="locale" value={l} current={l === locale}>
              {t(`languages.${l}`)}
            </MenuButton>
          ))}
        </form>
      </HeaderMenu>
      {cx?.plan &&
      rights.may("billing:manage") &&
      (cx.plan.trialDaysLeft !== null || cx.plan.key === "starter") ? (
        // the upgrade pill: in view of whoever can choose a plan, during the trial and on the entry
        // plan (spec 12 §12.5)
        <Link
          href="/settings/billing"
          className="hidden items-center gap-2 rounded-full border border-badge/50 bg-warning-soft py-1 ps-3 pe-1 text-[13px] font-medium whitespace-nowrap text-warning-soft-foreground hover:border-badge sm:inline-flex"
          data-testid="upgrade-pill"
        >
          {cx.plan.trialDaysLeft !== null
            ? t("trialLeft", { n: cx.plan.trialDaysLeft })
            : cx.plan.name}
          <span className="rounded-full bg-badge px-2.5 py-0.5 font-semibold text-badge-foreground">
            {t("upgrade")}
          </span>
        </Link>
      ) : null}
      {bell}
      {opens(rights, "/reservations/new") ? (
        <LinkButton href="/reservations/new" variant="primary" className="hidden sm:inline-flex">
          + {t("newReservation")}
        </LinkButton>
      ) : null}
    </>
  );

  // the way out of what a banner says, for whoever can take it
  const toBilling = (label: string) =>
    opens(rights, "/settings/billing") ? (
      <Link href="/settings/billing" className="font-medium underline">
        {label}
      </Link>
    ) : null;
  const banners = (
    <>
      <ConfirmedNotice text={tauth("stepUpConfirmed")} />
      {cx?.impersonation ? (
        <Alert tone="warning" live={false} data-testid="impersonation-banner">
          {to("banner", {
            org: cx.impersonation.orgName,
            // the operator's own clock zone is unknown on the server: say which zone it is
            time: `${clock(cx.impersonation.expiresAt, "UTC", locale)} UTC`,
          })}{" "}
          <Link href="/ops/impersonation" className="font-medium underline">
            {to("leave")}
          </Link>
        </Alert>
      ) : null}
      {cx?.state === "past_due" ? (
        <Alert tone="warning" live={false} data-testid="tenant-banner" data-state="past_due">
          {t("dunning")} {toBilling(t("billing"))}
        </Alert>
      ) : null}
      {cx?.leavingUntil ? (
        <Alert tone="warning" live={false} data-testid="tenant-banner" data-state="offboarding">
          {tb("leavingBanner", { date: longDate(cx.leavingUntil, locale) })}{" "}
          {toBilling(tb("leavingChange"))}
        </Alert>
      ) : null}
      {cx?.announcements.map((a) => (
        <Alert
          key={a.id}
          tone={a.level === "incident" ? "error" : a.level === "warning" ? "warning" : "info"}
          title={a.title}
          live={false}
          data-testid="announcement-banner"
        >
          {a.body}
        </Alert>
      ))}
      {cx?.access === "billing_only" ? (
        <Alert tone="error" live={false} data-testid="tenant-banner" data-state={cx.state}>
          {cx.state === "expired" ? tb("expired") : tb("suspended")} {toBilling(t("billing"))}
        </Alert>
      ) : null}
    </>
  );

  const pages: PaletteItem[] = [...sections, ...footerSections].flatMap((s) => [
    { id: s.item.href, title: s.item.label, href: s.item.href },
    ...s.tabs.map((tab) => ({
      id: tab.href,
      title: `${s.item.label} · ${tab.label}`,
      href: tab.href,
    })),
  ]);
  pages.push({ id: "/account", title: t("account"), href: "/account" });
  const paletteActions: PaletteItem[] = [
    { id: "new-reservation", title: t("newReservation"), href: "/reservations/new", hint: "N" },
    { id: "new-quote", title: tq("new"), href: "/reservations/quotes/new" },
    { id: "import", title: t("importAirbnb"), href: "/properties/import" },
    { id: "block", title: t("blockNights"), href: "/operations/blocks" },
    { id: "new-property", title: t("addProperty"), href: "/properties/new" },
  ].filter((a) => opens(rights, a.href));
  const goTo = Object.fromEntries(
    Object.entries({
      t: "/",
      i: "/inbox",
      c: "/calendar",
      r: "/reservations",
      o: "/operations",
      p: "/properties",
      s: "/settings",
      n: "/reservations/new",
    }).filter(([, href]) => opens(rights, href)),
  );
  const tp = await getTranslations("nav.palette");
  // the palette fills in {name} and {property} itself; asking for these as finished text logs a
  // formatting error for each one on every page
  const raw = (key: string): string => tp.raw(key as never) as string;
  const paletteLabels = {
    placeholder: tp("placeholder"),
    empty: tp("empty"),
    reservations: tp("reservations"),
    properties: tp("properties"),
    pages: tp("pages"),
    actions: tp("actions"),
    footer: tp("footer"),
    keys: tp("keys"),
    replyTo: raw("replyTo"),
    replySub: tp("replySub"),
    newFor: raw("newFor"),
    newForSub: tp("newForSub"),
    block: tp("block"),
    blockSub: tp("blockSub"),
    calendarOf: raw("calendarOf"),
    calendarOfSub: tp("calendarOfSub"),
    try: tp("try"),
    blockCmd: raw("blockCmd"),
    blockCmdSub: tp("blockCmdSub"),
    fromDay: raw("fromDay"),
    priceCmd: raw("priceCmd"),
    priceCmdSub: tp("priceCmdSub"),
    switchCmd: raw("switchCmd"),
    switchCmdSub: tp("switchCmdSub"),
    examples: [tp("example1"), tp("example2"), tp("example3")],
    languages: Object.fromEntries(LOCALES.map((l) => [l, t(`languages.${l}`)])),
  };

  return (
    <Doors
      pages={closedDoors(rights)}
      rights={PERMISSIONS.filter((p) => !rights.may(p) && !rights.own(p))}
      readOnly={t("readOnly")}
    >
      <ConsoleHotkeys
        search={paletteSearch}
        pages={pages}
        actions={paletteActions}
        goTo={goTo}
        labels={paletteLabels}
        onLocale={setLocaleAction}
      />
      <SessionKeepAlive />
      {org ? (
        <PhoneKeeper
          who={whoIs(org.orgId, session.userId)}
          publicKey={publicKey}
          waiting={badge.waiting}
        />
      ) : null}
      <ConsoleShell
        sections={sections}
        footerSections={footerSections}
        brand={brand}
        footer={footer}
        search={search}
        actions={actions}
        banners={banners}
        labels={{
          menu: t("menu"),
          close: t("closeMenu"),
          sectionPages: t("sectionPages"),
          more: t("more"),
          search: t("search"),
          skip: t("skipToContent"),
          account: t("account"),
        }}
        bell={bell}
        // the four a thumb needs most, and for whoever has fewer the next ones of their menu
        phoneTabs={[
          ...[
            { href: "/", label: t("dashboard") },
            { href: "/inbox", label: t("inbox"), badge: badge.waiting },
            { href: "/calendar", label: t("calendar") },
            { href: "/reservations", label: t("bookings") },
          ].filter((tab) => opens(rights, tab.href)),
          ...sections
            .map((s) => ({ href: s.item.href, label: s.item.label }))
            .filter((s) => !["/", "/inbox", "/calendar", "/reservations"].includes(s.href)),
        ].slice(0, 4)}
      >
        {children}
      </ConsoleShell>
    </Doors>
  );
}
