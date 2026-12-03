/**
 * Copy every row of one Neon database into another with the same schema, from a machine without a
 * TCP path to Postgres (the Neon serverless driver speaks the wire protocol over a WebSocket).
 * Used on 2026-12-03 to move production from AWS us-east-2 to eu-central-1. The target's tables
 * are emptied first. Neon does not grant session_replication_role, so as the tables' owner, inside
 * one transaction: user triggers are disabled, foreign keys dropped and re-added afterwards (which
 * validates every reference), forced row-level security lifted and restored. Sequences follow the
 * source, and every table's row count is compared at the end.
 *
 *   SOURCE_URL=… TARGET_URL=… tsx scripts/copy-neon.ts
 */
import { readFileSync } from "node:fs";
import { neonConfig, Pool, type PoolClient } from "@neondatabase/serverless";
import WebSocket from "ws";

const source = process.env.SOURCE_URL;
const target = process.env.TARGET_URL;
if (!source || !target) throw new Error("SOURCE_URL and TARGET_URL are required");
if (source === target) throw new Error("source and target are the same database");

const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
if (proxy) {
  const { HttpsProxyAgent } = await import("https-proxy-agent");
  const ca = process.env.NODE_EXTRA_CA_CERTS
    ? readFileSync(process.env.NODE_EXTRA_CA_CERTS)
    : undefined;
  const agent = new HttpsProxyAgent(proxy, ca ? { ca } : {});
  class ProxiedWebSocket extends WebSocket {
    constructor(address: string, protocols?: string | string[]) {
      super(address, protocols, { agent, ...(ca ? { ca } : {}) });
    }
  }
  neonConfig.webSocketConstructor = ProxiedWebSocket as unknown as typeof WebSocket;
} else neonConfig.webSocketConstructor = WebSocket as unknown as typeof WebSocket;

const BATCH = 2000;
const src = await new Pool({ connectionString: source }).connect();
const dst = await new Pool({ connectionString: target }).connect();
const q = async <T>(c: PoolClient, text: string, values: unknown[] = []) =>
  (await c.query(text, values)).rows as T[];
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

const tables = await q<{ schema: string; name: string }>(
  src,
  `select n.nspname as schema, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r','p') and not c.relispartition and n.nspname not in ('pg_catalog','information_schema','drizzle')
     and n.nspname not like 'pg_%' and n.nspname not like 'neon%' order by 1, 2`,
);
const qualified = (t: { schema: string; name: string }) => `${ident(t.schema)}.${ident(t.name)}`;
const started = Date.now();
await dst.query("begin");
const fks = await q<{ tbl: string; name: string; def: string }>(
  dst,
  `select c.conrelid::regclass::text as tbl, c.conname as name, pg_get_constraintdef(c.oid) as def
     from pg_constraint c join pg_namespace n on n.oid = c.connamespace
    where c.contype = 'f' and n.nspname not in ('pg_catalog','information_schema','drizzle')`,
);
const forced = await q<{ tbl: string }>(
  dst,
  `select c.oid::regclass::text as tbl from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r','p') and c.relforcerowsecurity and n.nspname not in ('pg_catalog','information_schema')`,
);
for (const f of fks) await dst.query(`alter table ${f.tbl} drop constraint ${ident(f.name)}`);
for (const f of forced) await dst.query(`alter table ${f.tbl} no force row level security`);
for (const t of tables) await dst.query(`alter table ${qualified(t)} disable trigger user`);
await dst.query(`truncate ${tables.map(qualified).join(", ")}`);
let rows = 0;
for (const t of tables) {
  const cols = await q<{ name: string }>(
    src,
    `select a.attname as name from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0
       and not a.attisdropped and a.attgenerated = '' order by a.attnum`,
    [qualified(t)],
  );
  const list = cols.map((c) => ident(c.name)).join(", ");
  for (let offset = 0; ; offset += BATCH) {
    const [batch] = await q<{ j: unknown[] | null }>(
      src,
      `select json_agg(to_jsonb(x)) as j from (select ${list} from ${qualified(t)} order by ctid limit ${BATCH} offset ${offset}) x`,
    );
    const data = batch?.j ?? [];
    if (data.length === 0) break;
    await dst.query(
      `insert into ${qualified(t)} (${list}) overriding system value select ${list} from jsonb_populate_recordset(null::${qualified(t)}, $1::jsonb)`,
      [JSON.stringify(data)],
    );
    rows += data.length;
    if (data.length < BATCH) break;
  }
}
const seqs = await q<{ schema: string; name: string }>(
  src,
  `select schemaname as schema, sequencename as name from pg_sequences where schemaname not in ('pg_catalog','information_schema') and schemaname not like 'neon%'`,
);
for (const s of seqs) {
  const [v] = await q<{ last_value: string | null; is_called: boolean }>(
    src,
    `select last_value, is_called from ${qualified(s)}`,
  );
  if (v?.last_value)
    await dst.query(`select setval($1, $2, $3)`, [qualified(s), v.last_value, v.is_called]);
}
for (const t of tables) await dst.query(`alter table ${qualified(t)} enable trigger user`);
for (const f of forced) await dst.query(`alter table ${f.tbl} force row level security`);
for (const f of fks)
  await dst.query(`alter table ${f.tbl} add constraint ${ident(f.name)} ${f.def}`);
await dst.query("commit");
console.log(
  `restored ${fks.length} foreign keys, ${forced.length} forced RLS tables, triggers on ${tables.length} tables`,
);

const mismatched: string[] = [];
for (const t of tables) {
  const [a] = await q<{ n: string }>(src, `select count(*)::text as n from ${qualified(t)}`);
  const [b] = await q<{ n: string }>(dst, `select count(*)::text as n from ${qualified(t)}`);
  if (a?.n !== b?.n) mismatched.push(`${qualified(t)}: ${a?.n} → ${b?.n}`);
}
console.log(
  `copied ${rows} rows in ${tables.length} tables and ${seqs.length} sequences in ${((Date.now() - started) / 1000).toFixed(1)} s; ` +
    (mismatched.length ? `MISMATCH:\n${mismatched.join("\n")}` : "every table's count matches"),
);
src.release();
dst.release();
process.exit(mismatched.length ? 1 : 0);
