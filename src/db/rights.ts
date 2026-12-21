/** The four fixed database roles (design section 2). */
export const DATABASE_ROLES = {
  owner: 'attendance_owner',
  app: 'attendance_app',
  retention: 'attendance_retention',
  purger: 'attendance_purger'
} as const;
export type DatabaseRoleNames = { [K in keyof typeof DATABASE_ROLES]: string };

/** Tables whose rows only the purger's functions may delete. */
export const PROTECTED_TABLES = [
  'audit_log', 'presence_reports', 'attendance_corrections', 'excused_absences',
  'attendance_marks', 'residents', 'users'
] as const;

export type TableRight = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
export interface TableRights {
  app: TableRight[];
  /** Columns the app may update when `app` lacks UPDATE on the whole table. */
  appUpdateColumns?: string[];
  purger: TableRight[];
}

/**
 * Every table in the schema, and nothing else (design section 3).
 * `attendance_retention` has no table rights. Only the owner has TRUNCATE,
 * REFERENCES or TRIGGER.
 */
export const RIGHTS_MATRIX: Record<string, TableRights> = {
  users: { app: ['SELECT', 'INSERT', 'UPDATE'], purger: ['SELECT', 'UPDATE', 'DELETE'] },
  residents: { app: ['SELECT', 'INSERT', 'UPDATE'], purger: ['SELECT', 'DELETE'] },
  rooms: { app: ['SELECT', 'INSERT', 'UPDATE'], purger: [] },
  attendance_marks: { app: ['SELECT', 'INSERT', 'UPDATE'], purger: ['SELECT', 'DELETE'] },
  attendance_corrections: { app: ['SELECT', 'INSERT'], purger: ['SELECT', 'DELETE'] },
  presence_reports: { app: ['SELECT', 'INSERT'], purger: ['SELECT', 'DELETE'] },
  excused_absences: {
    app: ['SELECT', 'INSERT'],
    appUpdateColumns: ['last_date', 'cancelled_by', 'cancelled_at', 'ended_by', 'ended_at'],
    purger: ['SELECT', 'DELETE']
  },
  audit_log: { app: ['SELECT', 'INSERT'], purger: ['SELECT', 'INSERT', 'DELETE'] },
  sessions: { app: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], purger: ['SELECT', 'DELETE'] },
  login_failures: { app: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], purger: ['SELECT', 'DELETE'] },
  known_devices: { app: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], purger: ['SELECT', 'DELETE'] },
  retention_periods: { app: ['SELECT'], purger: ['SELECT'] },
  schema_migrations: { app: [], purger: [] }
};
