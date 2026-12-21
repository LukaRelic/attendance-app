import { createPool } from '../db/pool.ts';
import { t } from '../i18n/index.ts';
import { runRetention } from '../retention/run.ts';
import type { RetentionFailure } from '../retention/run.ts';

const reasons: Record<RetentionFailure, string> = {
  missing_period: t('cli.retention.missing_period'),
  invalid_period: t('cli.retention.invalid_period'),
  placeholder: t('cli.retention.placeholder'),
  busy: t('cli.retention.busy'),
  error: t('cli.retention.error')
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  const dryRun = args.length === 1 && args[0] === '--dry-run';
  if (args.length > 0 && !dryRun) {
    process.stderr.write(`${t('cli.retention.usage')}\n`);
    process.exitCode = 1;
  } else {
    const databaseUrl = process.env.RETENTION_DATABASE_URL;
    const allowPlaceholderSetting = process.env.RETENTION_ALLOW_PLACEHOLDER;
    if (!databaseUrl) {
      process.stderr.write(`${t('cli.retention.database_url_required')}\n`);
      process.exitCode = 1;
    } else if (allowPlaceholderSetting !== undefined && !['true', 'false'].includes(allowPlaceholderSetting)) {
      process.stderr.write(`${t('cli.retention.invalid_placeholder_setting')}\n`);
      process.exitCode = 1;
    } else {
      const pool = createPool(databaseUrl);
      try {
        const outcome = await runRetention(pool, {
          dryRun,
          allowPlaceholder: allowPlaceholderSetting === 'true'
        });
        // Also after a failure: the kinds listed here are already deleted for good.
        for (const result of outcome.results) {
          const line = dryRun
            ? t('cli.retention.dry_run_line', { ...result })
            : t('cli.retention.line', { ...result });
          process.stdout.write(`${line}\n`);
        }
        if (outcome.kind === 'done') {
          process.stdout.write(
            `${dryRun ? t('cli.retention.dry_run_summary') : t('cli.retention.summary')}\n`
          );
        } else {
          const kind = outcome.failedKind ?? '-';
          process.stderr.write(
            `${t('cli.retention.failed', { kind, reason: reasons[outcome.reason] })}\n`
          );
          if (!dryRun) {
            process.stderr.write(
              `${outcome.results.length > 0 ? t('cli.retention.stopped_partway') : t('cli.retention.stopped_unchanged')}\n`
            );
          }
          process.exitCode = 1;
        }
      } catch {
        process.stderr.write(`${t('cli.retention.error')}\n`);
        process.exitCode = 1;
      } finally {
        await pool.end().catch(() => {
          process.stderr.write(`${t('cli.retention.error')}\n`);
          process.exitCode = 1;
        });
      }
    }
  }
}
