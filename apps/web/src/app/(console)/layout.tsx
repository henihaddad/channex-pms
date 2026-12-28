import { SessionKeepAlive } from "@/components/session-keep-alive";
import type React from "react";
import Link from "@/components/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { REPORT_KEYS, reportLanguage, reportWords } from "@pms/core";
import { LOCALES } from "@/i18n/request";
import { currentOrgId, currentSession } from "@/server/session";
import { inboxBadge } from "@/server/inbox-badge";
import { reservationBadges } from "@/server/reservation-badges";
import { consoleContext } from "@/server/console-context";
import { currentAccess } from "@/server/access";
import {
  currentRoleKey,
  currentUserProfile,
  memberships,
  passwordFreshFor,
} from "@/server/auth-flows";
import { confirmIdentityAction, logoutAction } from "../(auth)/auth.actions";
import { setLocaleAction } from "./shell.actions";
import { deleteSampleAction, leaveSampleAction, switchOrgAction } from "./workspace.actions";
import { Logo } from "@/components/logo";
import {
  Alert,
  ConfirmSubmit,
  IdentityProvider,
  LinkButton,
  SubmitButton,
  type PaletteItem,
} from "@/components/ui";
import { ConsoleHotkeys } from "@/components/ui/hotkeys";
import { paletteSearch } from "./palette.actions";
import { ConsoleShell, type NavSectionDef } from "./console-shell";
import { BellLink, HeaderMenu, MenuButton, MenuLink } from "./header-menus";
import { navIcons } from "./nav-icons";
import { homeOf, opens, openSections } from "./places";
import { clock, longDay } from "@/lib/format";

/**
 * The console shell (design canvas, November 2026). Ten destinations in one
 * flat list that never folds, Settings and the account at the foot of the
 * rail, the pages inside a section as tabs, and the one search a manager
 * reaches for in the header. The bridge rail along the top is the brand's one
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
    tcal,
    tauth,
    freshFor,
    access,
  ] = await Promise.all([
    orgId ? inboxBadge(orgId, session.userId) : { waiting: 0, breaching: 0, reviewsToAnswer: 0 },
    orgId ? reservationBadges(orgId) : { requests: 0, needsRoom: 0 },
    orgId ? consoleContext(orgId) : null,
    memberships(session.userId),
    currentUserProfile(session.userId),
    orgId ? currentRoleKey(session.userId, orgId) : null,
    getLocale(),
    getTranslations("nav"),
    getTranslations("billing"),
    getTranslations("ops"),
    getTranslations("reservations"),
    getTranslations("inbox"),
    getTranslations("operations"),
    getTranslations("owners"),
    getTranslations("paymentPlans"),
    getTranslations("channels"),
    getTranslations("properties"),
    getTranslations("financials"),
    getTranslations("calendar"),
    getTranslations("auth"),
    passwordFreshFor(),
    currentAccess(),
  ]);
  const org = orgs.find((o) => o.orgId === orgId) ?? orgs[0];
  // the role in the org from the cookie came with the rest; only a fallback org needs its own read
  const roleKey =
    org && org.orgId === orgId
      ? ownRole
      : org
        ? await currentRoleKey(session.userId, org.orgId)
        : null;

  // what is drawn around the page fits the person (RBAC-11); with no organization chosen, all of it
  const may = (href: string) => !access || opens(access, href);
  const mayBook = !access || access.can("booking:create");
  const every: NavSectionDef[] = [
    {
      item: { href: "/", label: t("dashboard") },
      tabs: [{ href: "/opportunities", label: t("tabs.opportunities") }],
    },
    {
      item: {
        href: "/inbox",
        label: t("inbox"),
        badge: badge.waiting,
        alert: badge.breaching > 0,
        badgeLabel:
          badge.breaching > 0
            ? t("inboxBadgeLate", { waiting: badge.waiting, late: badge.breaching })
            : t("inboxBadge", { waiting: badge.waiting }),
        testId: "nav-inbox",
      },
      firstTab: t("tabs.conversations"),
      tabs: [
        { href: "/inbox/automation", label: ti("automation") },
        { href: "/inbox/templates", label: ti("templates") },
        { href: "/reviews", label: t("reviews"), count: badge.reviewsToAnswer },
        { href: "/inbox/kpi", label: ti("kpi") },
      ],
    },
    {
      item: { href: "/calendar", label: t("calendar") },
      firstTab: t("tabs.calendar"),
      tabs: [
        { href: "/calendar/rules", label: t("tabs.priceRules") },
        { href: "/calendar/settings", label: tcal("settings.title") },
      ],
    },
    {
      item: { href: "/reservations", label: t("reservations") },
      firstTab: t("tabs.all"),
      // Front desk (hotel-kind only, spec 08 §8.10) is reached from Check-in, not a tab of its own.
      tabs: [
        { href: "/reservations/check-in", label: t2("tabs.checkIn") },
        { href: "/reservations/guests", label: t2("tabs.guests") },
        {
          href: "/reservations/requests",
          label: t2("tabs.requests"),
          count: resBadges.requests || undefined,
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
        { href: "/maintenance", label: top("board.tabIssues") },
        { href: "/operations/crews", label: top("board.tabTeam") },
        { href: "/operations/blocks", label: top("blocks") },
      ],
    },
    {
      item: { href: "/properties", label: t("properties") },
      tabs: [
        { href: "/properties/rooms", label: tprop("tabs.rooms") },
        { href: "/properties/combined", label: tprop("tabs.combined") },
        { href: "/properties/rate-plans", label: tprop("tabs.plans") },
        { href: "/properties/amenities", label: tprop("tabs.amenities") },
      ],
    },
    {
      item: { href: "/channels", label: t("channels") },
      firstTab: t("tabs.connections"),
      tabs: [
        { href: "/channels/rooms", label: tch("board.roomsTab") },
        { href: "/booking-engine", label: t("bookingEngine") },
        { href: "/sync-health", label: t("syncHealth") },
      ],
    },
    {
      item: { href: "/financials", label: t("financials") },
      firstTab: t("tabs.overview"),
      tabs: [
        { href: "/financials/transactions", label: tfin("transactions") },
        { href: "/financials/payment-plans", label: tpay("title") },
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
      tabs: [
        { href: "/reports/budgets", label: t("tabs.budgets") },
        { href: "/alerts", label: t("alerts") },
      ],
    },
  ];
  const sections = access ? openSections(access, every) : every;
  const settings: NavSectionDef[] = [
    {
      item: {
        href: "/settings",
        label: t("settings"),
        testId: "nav-settings",
      },
      // the settings pages are a left sub-nav inside the section (settings/layout.tsx)
      tabs: [],
    },
  ];
  const footerSections = settings.filter((s) => may(s.item.href));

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

  const brand = (
    <div className="px-5 pt-5 pb-3">
      <Link
        href={(access && homeOf(access)) ?? "/"}
        className="inline-flex text-foreground"
        aria-label="OTAbridge"
      >
        <Logo size={28} />
      </Link>
      <div className="bridge-rail mt-4 h-px w-full opacity-60" />
      {org ? (
        <p className="truncate-name mt-3 text-xs font-semibold text-muted" data-testid="org-name">
          {org.name}
        </p>
      ) : null}
    </div>
  );

  const roleLabel = roleKey ? t(`roles.${roleKey}` as never) : null;
  const footer = (
    <details className="group relative" data-menu>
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
          <form action={switchOrgAction} className="flex flex-col border-b border-border pb-1">
            <p className="px-3 pt-1.5 pb-1 text-[11px] font-bold tracking-wider text-muted uppercase">
              {t("switchOrg")}
            </p>
            {orgs.map((o) => (
              <button
                key={o.orgId}
                type="submit"
                name="orgId"
                value={o.orgId}
                disabled={o.orgId === org?.orgId}
                aria-current={o.orgId === org?.orgId ? "true" : undefined}
                className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-start text-foreground hover:bg-default disabled:cursor-default disabled:hover:bg-transparent"
                data-testid="switch-org"
              >
                <span className="truncate-name">{o.name}</span>
                {o.orgId === org?.orgId ? (
                  <span aria-hidden="true" className="text-accent">
                    ✓
                  </span>
                ) : null}
              </button>
            ))}
          </form>
        ) : null}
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

  const search = (
    <form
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
  );

  const bell = may("/alerts") ? (
    <BellLink href="/alerts" count={badge.breaching} label={t("activity")} />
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
        {may("/settings/support") ? (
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
      may("/settings/billing") &&
      (cx.plan.trialDaysLeft !== null || cx.plan.key === "starter") ? (
        // the upgrade pill: always in view during the trial and on the entry plan (spec 12 §12.5)
        <Link
          href="/settings/billing"
          className="hidden items-center gap-2 rounded-full border border-badge/50 bg-warning-soft py-1 ps-3 pe-1 text-[13px] font-medium text-warning-soft-foreground hover:border-badge sm:inline-flex"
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
      {mayBook ? (
        <LinkButton href="/reservations/new" variant="primary" className="hidden sm:inline-flex">
          + {t("newReservation")}
        </LinkButton>
      ) : null}
    </>
  );

  const banners = (
    <>
      {org?.sample ? (
        <Alert tone="info" live={false} data-testid="sample-banner">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span>
              <strong className="font-semibold">{t("sample.title")}</strong>{" "}
              <span className="max-lg:hidden">{t("sample.body")}</span>
            </span>
            <span className="flex shrink-0 gap-2">
              {orgs.some((o) => !o.sample) ? (
                <form action={leaveSampleAction}>
                  <SubmitButton variant="secondary" size="sm" testId="sample-leave">
                    {t("sample.leave")}
                  </SubmitButton>
                </form>
              ) : null}
              <form action={deleteSampleAction}>
                <ConfirmSubmit
                  variant="ghost"
                  title={t("sample.deleteTitle")}
                  body={t("sample.deleteBody")}
                  confirmLabel={t("sample.delete")}
                  cancelLabel={t("sample.keep")}
                  testId="sample-delete"
                >
                  {t("sample.delete")}
                </ConfirmSubmit>
              </form>
            </span>
          </div>
        </Alert>
      ) : null}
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
          {t("dunning")}{" "}
          <Link href="/settings/billing" className="font-medium underline">
            {t("billing")}
          </Link>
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
          {cx.purgedOn
            ? tb("closing.banner", { date: longDay(cx.purgedOn, locale) })
            : cx.state === "expired"
              ? tb("expired")
              : tb("suspended")}{" "}
          <Link href="/settings/billing" className="font-medium underline">
            {t("billing")}
          </Link>
        </Alert>
      ) : null}
    </>
  );

  const reports = reportWords(reportLanguage(locale)).reports;
  const pages: PaletteItem[] = [
    ...[...sections, ...footerSections].flatMap((s) => [
      { id: s.item.href, title: s.item.label, href: s.item.href },
      ...s.tabs.map((tab) => ({
        id: tab.href,
        title: `${s.item.label} · ${tab.label}`,
        href: tab.href,
      })),
    ]),
    // "city tax" finds the report of that name
    ...REPORT_KEYS.map((key) => ({
      id: `report ${key}`,
      title: `${t("reports")} · ${reports[key].name}`,
      subtitle: reports[key].about,
      href: `/reports/${key}`,
      onlyFound: true,
    })),
  ];
  const paletteActions: PaletteItem[] = [
    {
      id: "new-reservation",
      title: t("newReservation"),
      href: "/reservations/new",
      hint: "N",
      may: mayBook,
    },
    {
      id: "import",
      title: t("importAirbnb"),
      href: "/properties/import",
      may: !access || access.can("channel_account:manage"),
    },
    {
      id: "block",
      title: t("blockNights"),
      href: "/operations/blocks",
      may: may("/operations/blocks"),
    },
    {
      id: "new-property",
      title: t("addProperty"),
      href: "/properties/new",
      may: !access || access.can("property:create"),
    },
  ].flatMap(({ may: open, ...action }) => (open ? [action] : []));
  const everyKey = {
    t: "/",
    i: "/inbox",
    c: "/calendar",
    r: "/reservations",
    o: "/operations",
    p: "/properties",
    s: "/settings",
  };
  const goTo = {
    ...Object.fromEntries(Object.entries(everyKey).filter(([, href]) => may(href))),
    ...(mayBook ? { n: "/reservations/new" } : {}),
  };
  const tp = await getTranslations("nav.palette");
  // raw: the palette puts in the name or the day itself, while somebody types
  const word = (key: Parameters<typeof tp.raw>[0]) => tp.raw(key) as string;
  const paletteLabels = {
    placeholder: word("placeholder"),
    empty: word("empty"),
    guests: word("guests"),
    reservations: word("reservations"),
    properties: word("properties"),
    pages: word("pages"),
    actions: word("actions"),
    footer: word("footer"),
    keys: word("keys"),
    replyTo: word("replyTo"),
    replySub: word("replySub"),
    newFor: word("newFor"),
    newForSub: word("newForSub"),
    calendarOf: word("calendarOf"),
    calendarOfSub: word("calendarOfSub"),
    try: word("try"),
    blockCmd: word("blockCmd"),
    blockCmdSub: word("blockCmdSub"),
    fromDay: word("fromDay"),
    priceCmd: word("priceCmd"),
    priceCmdSub: word("priceCmdSub"),
    switchCmd: word("switchCmd"),
    switchCmdSub: word("switchCmdSub"),
    examples: [word("example1"), word("example2"), word("example3")],
    languages: Object.fromEntries(LOCALES.map((l) => [l, t(`languages.${l}`)])),
  };

  return (
    <>
      <ConsoleHotkeys
        search={paletteSearch}
        pages={pages}
        actions={paletteActions}
        goTo={goTo}
        labels={paletteLabels}
        onLocale={setLocaleAction}
      />
      <SessionKeepAlive />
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
        }}
        bell={bell}
        // four places at most, "More" opens the rest; "Bookings" is the word that fits there
        phoneTabs={sections.slice(0, 4).map(({ item }) => ({
          href: item.href,
          label: item.href === "/reservations" ? t("bookings") : item.label,
          badge: item.badge,
        }))}
      >
        <IdentityProvider
          freshFor={freshFor}
          confirm={confirmIdentityAction}
          email={me?.email ?? ""}
          words={{
            title: tauth("stepUpTitle"),
            password: tauth("yourPassword"),
            hint: tauth("identityHint"),
            confirm: tauth("stepUpSubmit"),
            checking: tauth("checking"),
            cancel: tauth("notNow"),
            empty: tauth("errors.passwordMissing"),
          }}
        >
          {children}
        </IdentityProvider>
      </ConsoleShell>
    </>
  );
}
