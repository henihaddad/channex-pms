# Runbook: Restore from backup

**Symptom.** Data loss or corruption; a failed migration that cannot roll forward; a compliance request to restore a point in time.

**How to confirm.** Identify the last good backup (`scripts/backup.sh` writes `backups/pms-<timestamp>.dump`); confirm its size and `pg_restore --list`. A file that ends in `.part` is a backup that was never finished.

**Blast radius.** Everything after the restore point is lost unless re-ingested: bookings re-arrive from Channex (they are re-sent until acked), ARI is re-pushed from local state.

**Immediate mitigation.** Stop web and worker. `scripts/restore.sh <dump>` into a fresh database, then the migrate job, which brings an older backup up to the installed version. [Backups](../install.md#backups) has the commands for a Compose installation; elsewhere set `DATABASE_URL` and run `pnpm --filter @pms/db db:migrate`. Start the worker first: it pulls the booking feed and re-pushes pending ARI. Verify the audit chain (`audit.verify` job).

A backup carries no rights, because it has to fit a server on which nobody has the same name. The restore gives the app's role (`pms_app`) its rights back from `packages/db/rights.sql`; the migrate job does the same for a database that was restored by hand. `role "pms_app" does not exist` or `permission denied for table …` in the log means that neither has run.

**Root cause.** Record the incident, re-apply any erasure requests made after the restore point (spec 13 §13.4), rotate secrets if the cause was a compromise.

**Who to tell.** Every tenant whose data window was affected; the DPO if personal data was involved.
