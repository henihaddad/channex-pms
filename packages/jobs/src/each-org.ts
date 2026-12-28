import type { Logger } from "@pms/runtime";

/**
 * A nightly run over every customer. What goes wrong for one of them stays theirs: the log says
 * whose run failed and the others still get theirs.
 */
export async function eachOrg(
  log: Logger,
  job: string,
  orgs: readonly string[],
  run: (orgId: string) => Promise<void>,
): Promise<void> {
  for (const orgId of orgs)
    try {
      await run(orgId);
    } catch (e) {
      log.error({ orgId, job, err: e instanceof Error ? e.message : String(e) }, "org.run.failed");
    }
}
