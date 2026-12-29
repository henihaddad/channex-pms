import { ClientMessages, EVERY_PAGE } from "@/components/client-messages";
import { NoticeBell } from "@/components/notices/bell";
import { NoticeCenter } from "@/components/notices/center";
import { SessionKeepAlive } from "@/components/session-keep-alive";
import { Fragment } from "react";
import type React from "react";
import type { Metadata } from "next";
import Link from "@/components/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { accountLanguage, REPORT_KEYS, REPORTS, reportWords } from "@pms/core";
import { LOCALES } from "@/i18n/request";
import { askedPath, via } from "@/server/asked";
import { currentOrgId, currentSession } from "@/server/session";
import { inboxBadge } from "@/server/inbox-badge";
import { reservationBadges } from "@/server/reservation-badges";
import { consoleContext } from "@/server/console-context";
import { currentRoleKey, currentUserProfile, memberships } from "@/server/auth-flows";
import { homeOf } from "@/server/home";
import { myRights } from "@/server/my-rights";
import { bellOf } from "@/server/notices";
import { logoutAction } from "../(auth)/auth.actions";
import { setLocaleAction } from "./shell.actions";
import { Logo } from "@/components/logo";
import { OtherOrgs } from "@/components/other-orgs";
import { Alert, LinkButton, type PaletteItem } from "@/components/ui";
import { ConsoleHotkeys } from "@/components/ui/hotkeys";
import { paletteSearch } from "./palette.actions";
import { ConsoleShell, type NavSectionDef } from "./console-shell";
import { HeaderMenu, MenuButton, MenuLink } from "./header-menus";
import { openSections, opens } from "./nav";
import { navIcons } from "./nav-icons";
import { APP_ICONS } from "@/lib/app-icons";
import { clock, dayMonthYear } from "@/lib/format";

/** On a phone's Home Screen the console is an app: it opens on its own, and it can show notifications. */
export const metadata: Metadata = {
  manifest: "/app.webmanifest",
  appleWebApp: { capable: true, title: "OTAbridge", statusBarStyle: "default" },
  icons: APP_ICONS,
};

/**
 * The console shell (design canvas, November 2026). Ten destinations in one
 * flat list that never folds, Settings and the account at the foot of the
 * rail, the pages inside a section as tabs, and the one search a manager
 * reaches for in the header. The bridge rail along the top is the brand's one
 * device. Everything on it is what the person in front of it can open (RBAC-2).
 */
export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const session = await currentSession();
  if (!session) redirect(via("/login", await askedPath()));
  const orgId = await currentOrgId();
  // every read below is independent of the others: one round of parallel transactions
  const [
    bell,
    badge,
    resBadges,
    cx,
    rights,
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
    tcal,
    tprop,
    tfin,
  ] = await Promise.all([
    bellOf(),
    orgId ? inboxBadge(orgId, session.userId) : { unread: 0, breaching: 0, reviewsToAnswer: 0 },
    orgId ? reservationBadges(orgId) : { requests: 0, needsRoom: 0 },
    orgId ? consoleContext(orgId) : null,
    myRights(),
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
    getTranslations("calendarLinks"),
    getTranslations("properties"),
    getTranslations("financials"),
  ]);
  // somebody who left this organization, or an operator visiting it, has no name and no role in it
  const orgName = orgs.find((o) => o.orgId === orgId)?.name ?? cx?.impersonation?.orgName;

  const { may } = rights;
  const allSections: NavSectionDef[] = [
    { item: { href: "/", label: t("dashboard") }, tabs: [] },
    {
      item: {
        href: "/inbox",
        label: t("inbox"),
        badge: badge.unread,
        alert: badge.breaching > 0,
        badgeLabel:
          badge.breaching > 0
            ? t("inboxBadgeLate", { unread: badge.unread, late: badge.breaching })
            : t("inboxBadge", { unread: badge.unread }),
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
        { href: "/calendar/opportunities", label: t("tabs.opportunities") },
        { href: "/calendar/pricing", label: t("tabs.smartPricing") },
        { href: "/calendar/rules", label: t("tabs.bookingRules") },
        { href: "/calendar/fees", label: t("tabs.fees") },
        { href: "/calendar/settings", label: t("tabs.pricingRules") },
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
        { href: "/properties/rate-plans", label: tprop("tabs.plans") },
        { href: "/properties/combined", label: tprop("tabs.combined") },
        { href: "/properties/amenities", label: tprop("tabs.amenities") },
        { href: "/properties/getting-in", label: tprop("tabs.gettingIn") },
      ],
    },
    {
      item: { href: "/channels", label: t("channels") },
      firstTab: t("tabs.connections"),
      tabs: [
        { href: "/channels/rooms", label: tch("board.roomsTab") },
        { href: "/channels/calendars", label: tcal("title") },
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
  const sections = openSections(allSections, rights);
  const footerSections: NavSectionDef[] = [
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

  // the pieces handed to the shell carry a key: it sets them side by side in the browser
  const brand = (
    <div key="brand" className="px-5 pt-5 pb-3">
      <Link href={homeOf(rights)} className="inline-flex text-foreground" aria-label="OTAbridge">
        <Logo size={28} />
      </Link>
      <div className="bridge-rail mt-4 h-px w-full opacity-60" />
      {orgName ? (
        <p className="mt-3 truncate text-xs font-semibold text-muted" data-testid="org-name">
          {orgName}
        </p>
      ) : null}
    </div>
  );

  const roleLabel = ownRole ? t(`roles.${ownRole}` as never) : null;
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
          <span className="block truncate">{shortName}</span>
          <span className="block truncate text-[11px] font-normal text-muted">
            {[roleLabel, orgName].filter(Boolean).join(" · ")}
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
        <OtherOrgs
          orgs={orgs}
          current={orgId}
          label={(name) => t("openOrg", { name })}
          className="w-full rounded-lg px-3 py-2 text-start text-foreground hover:bg-default"
        />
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

  const search = may("booking:read") ? (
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

  // where only the bill can be opened, the pages a notification leads to cannot
  const told = cx?.access === "billing_only" ? null : bell;
  const bellMenu = told ? (
    <NoticeBell key="bell" settings="/settings/notifications" own={told.own} />
  ) : null;
  const actions = (
    <Fragment key="actions">
      <HeaderMenu label={t("help")} testId="help-menu">
        <MenuLink
          href="https://github.com/henihaddad/channex-pms/blob/main/docs/operate.md"
          external
          testId="help-link"
        >
          {t("operateGuide")}
        </MenuLink>
        {opens("/settings/support", rights) ? (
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
      opens("/settings/billing", rights) &&
      (cx.plan.trialDaysLeft !== null || cx.plan.key === "starter") ? (
        // the upgrade pill: always in view during the trial and on the entry plan (spec 12 §12.5),
        // for the people who can choose one
        <Link
          href="/settings/billing"
          className="hidden shrink-0 items-center gap-2 rounded-full border border-badge/50 bg-warning-soft py-1 ps-1 pe-1 text-[13px] font-medium whitespace-nowrap text-warning-soft-foreground min-[72rem]:ps-3 hover:border-badge sm:inline-flex"
          data-testid="upgrade-pill"
        >
          {cx.plan.trialDaysLeft !== null ? (
            <>
              <span className="max-[72rem]:sr-only min-[85rem]:hidden">
                {t("trialShort", { n: cx.plan.trialDaysLeft })}
              </span>
              <span className="hidden min-[85rem]:inline">
                {t("trialLeft", { n: cx.plan.trialDaysLeft })}
              </span>
            </>
          ) : (
            cx.plan.name
          )}
          <span className="rounded-full bg-badge px-2.5 py-0.5 font-semibold text-badge-foreground">
            {t("upgrade")}
          </span>
        </Link>
      ) : null}
      {bellMenu}
      {may("booking:create") ? (
        <LinkButton href="/reservations/new" variant="primary" className="hidden sm:inline-flex">
          + {t("newReservation")}
        </LinkButton>
      ) : null}
    </Fragment>
  );

  const banners = (
    <Fragment key="banners">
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
          {cx.deletedOn
            ? tb("closing.banner", { date: dayMonthYear(cx.deletedOn, locale) })
            : cx.state === "expired"
              ? tb("expired")
              : tb("suspended")}{" "}
          <Link href="/settings/billing" className="font-medium underline">
            {t("billing")}
          </Link>
        </Alert>
      ) : null}
    </Fragment>
  );

  const { reports } = reportWords(accountLanguage(locale));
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
    ...REPORT_KEYS.filter((key) => opens("/reports", rights) && may(REPORTS[key].permission)).map(
      (key) => ({
        id: `report ${key}`,
        title: `${t("reports")} · ${reports[key].name}`,
        subtitle: reports[key].about,
        href: `/reports/${key}`,
        onlyFound: true,
      }),
    ),
  ];
  const paletteActions: PaletteItem[] = [
    ...(may("booking:create")
      ? [
          {
            id: "new-reservation",
            title: t("newReservation"),
            href: "/reservations/new",
            hint: "N",
          },
        ]
      : []),
    ...(may("channel_account:manage")
      ? [{ id: "import", title: t("importAirbnb"), href: "/properties/import" }]
      : []),
    ...(may("block:manage")
      ? [{ id: "block", title: t("blockNights"), href: "/operations/blocks" }]
      : []),
    ...(may("property:create")
      ? [{ id: "new-property", title: t("addProperty"), href: "/properties/new" }]
      : []),
  ];
  const goTo = Object.fromEntries(
    Object.entries({
      t: "/",
      i: "/inbox",
      c: "/calendar",
      r: "/reservations",
      o: "/operations",
      p: "/properties",
      s: "/settings",
    }).filter(([, href]) => opens(href, rights)),
  );
  const tp = await getTranslations("nav.palette");
  // filled in the browser with what the host types ("Reply to {name}"): sent as they are written
  const raw = (key: string) => tp.raw(key) as string;
  const paletteLabels = {
    placeholder: tp("placeholder"),
    empty: tp("empty"),
    guests: tp("guests"),
    reservations: tp("reservations"),
    properties: tp("properties"),
    pages: tp("pages"),
    actions: tp("actions"),
    footer: tp("footer"),
    keys: tp("keys"),
    replyTo: raw("replyTo"),
    replySub: raw("replySub"),
    newFor: raw("newFor"),
    newForSub: raw("newForSub"),
    calendarOf: raw("calendarOf"),
    calendarOfSub: raw("calendarOfSub"),
    try: tp("try"),
    blockCmd: raw("blockCmd"),
    blockCmdSub: raw("blockCmdSub"),
    fromDay: raw("fromDay"),
    priceCmd: raw("priceCmd"),
    priceCmdSub: raw("priceCmdSub"),
    switchCmd: raw("switchCmd"),
    switchCmdSub: raw("switchCmdSub"),
    examples: [tp("example1"), tp("example2"), tp("example3")],
    languages: Object.fromEntries(LOCALES.map((l) => [l, t(`languages.${l}`)])),
  };

  const shell = (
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
      bell={bellMenu}
      phoneTabs={sections
        .slice(0, 4)
        .map(({ item }) => ({ href: item.href, label: item.label, badge: item.badge }))}
    >
      {children}
    </ConsoleShell>
  );
  return (
    <>
      <ConsoleHotkeys
        search={paletteSearch}
        pages={pages}
        actions={paletteActions}
        goTo={goTo}
        can={{
          search: may("booking:read"),
          book: may("booking:create"),
          reply: opens("/inbox", rights),
          calendar: opens("/calendar", rights),
          block: may("block:manage"),
          price: opens("/calendar/settings", rights),
        }}
        labels={paletteLabels}
        onLocale={setLocaleAction}
      />
      <SessionKeepAlive />
      <ClientMessages namespaces={[...EVERY_PAGE, "notices"]}>
        {told ? (
          <NoticeCenter me={told.me} initial={told.unseen}>
            {shell}
          </NoticeCenter>
        ) : (
          shell
        )}
      </ClientMessages>
    </>
  );
}
