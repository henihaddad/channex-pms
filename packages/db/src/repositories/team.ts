import { sql } from "drizzle-orm";
import { ACTING_USER, isoAt, rawRows, type Tx } from "../tenant.js";
import { DrizzleCleaningRepository } from "./cleaning.js";
import { askNews } from "./outbox.js";

export interface MemberRow {
  grantId: string;
  userId: string;
  name: string;
  /** What they sign in with; null for somebody with a link of their own. */
  email: string | null;
  roleKey: string | null;
  expiresAt: string | null;
  link: PersonsLink | null;
}

/** How somebody without an account is reached, and whether they came (spec 02 RBAC-13). */
export interface PersonsLink {
  /** The language of their page and of what is sent to them. */
  language: string;
  /** Digits with the country code. */
  phone: string | null;
  email: string | null;
  /** When they last opened their link; null until they do. */
  seenAt: string | null;
}

/** What somebody had to do and has not begun: it needs somebody else now. */
export interface LeftWork {
  cleans: number;
  repairs: number;
  conversations: number;
}

/** What somebody can still do for the organization, after their role changed or ended. */
export interface StillDoes {
  cleans: boolean;
  repairs: boolean;
  conversations: boolean;
}

/** The people who work for an organization (spec 02 §2.2). */
export class DrizzleTeamRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** Everybody with a role today. The owners' logins are apart: they are given on the owner's page. */
  async members(): Promise<MemberRow[]> {
    return rawRows<MemberRow>(
      this.tx,
      sql`select g.id as "grantId", u.id as "userId", u.name, u.email, g.role_key as "roleKey", g.expires_at::text as "expiresAt",
          case when l.user_id is not null then json_build_object('language', u.locale, 'phone', l.phone, 'email', l.email, 'seenAt', ${isoAt(sql`l.seen_at`)}) end as link
        from "grant" g join "user" u on u.id = g.subject_id
          left join personal_link l on l.org_id = g.org_id and l.user_id = u.id
        where g.org_id = ${this.orgId} and g.subject_type = 'user' and g.revoked_at is null and (g.expires_at is null or g.expires_at > now())
          and g.role_key is distinct from 'owner'
        order by lower(u.name), u.id, g.created_at`,
    );
  }

  /** How many people sign in to see their own places. */
  async ownerLogins(): Promise<number> {
    const [r] = await rawRows<{ n: number }>(
      this.tx,
      sql`select count(distinct g.subject_id)::int as n from "grant" g
        where g.org_id = ${this.orgId} and g.subject_type = 'user' and g.role_key = 'owner' and g.revoked_at is null
          and (g.expires_at is null or g.expires_at > now())`,
    );
    return r?.n ?? 0;
  }

  /**
   * Somebody left the team, or does other work now: what waited for them waits for anybody again,
   * instead of for a person who cannot open it. A clean they are doing at this moment stays theirs.
   */
  async handBack(userId: string, still: StillDoes): Promise<LeftWork> {
    const cleans = still.cleans ? 0 : await this.cleansBack(userId);
    const repairs = still.repairs ? 0 : await this.repairsBack(userId);
    const conversations = still.conversations ? 0 : await this.conversationsBack(userId);
    if (cleans + repairs > 0) await askNews(this.tx, this.orgId);
    return { cleans, repairs, conversations };
  }

  private async cleansBack(userId: string): Promise<number> {
    await this.tx.execute(
      sql`delete from crew_member where org_id = ${this.orgId} and user_id = ${userId}`,
    );
    await new DrizzleCleaningRepository(this.tx, this.orgId).noLongerRegular(userId);
    const rows = await rawRows(
      this.tx,
      sql`update turnover_task t set assignee_id = null, crew_id = null, assigned_by = ${ACTING_USER}, state = 'planned', escalated_level = null, updated_at = now()
        from property p where p.id = t.property_id and t.org_id = ${this.orgId} and t.assignee_id = ${userId}
          and t.state in ('assigned', 'accepted') and t.date >= (now() at time zone p.timezone)::date
        returning t.id`,
    );
    return rows.length;
  }

  private async repairsBack(userId: string): Promise<number> {
    const rows = await rawRows(
      this.tx,
      sql`update maintenance_issue set assignee_id = null, assigned_by = ${ACTING_USER},
          state = case when state = 'assigned' and coalesce(vendor, '') = '' then 'open' else state end
        where org_id = ${this.orgId} and assignee_id = ${userId} and state <> 'closed' returning id`,
    );
    return rows.length;
  }

  private async conversationsBack(userId: string): Promise<number> {
    const rows = await rawRows(
      this.tx,
      sql`update message_thread set assignee_id = null, updated_at = now()
        where org_id = ${this.orgId} and assignee_id = ${userId} and state = 'open' returning id`,
    );
    return rows.length;
  }
}
