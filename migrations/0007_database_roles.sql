-- Least privilege (design sections 2 and 3). The roles come from `npm run db:roles`;
-- this migration runs as attendance_owner, which owns the schema and every table.
DO $$
DECLARE s text := quote_ident(current_schema());
BEGIN
  EXECUTE format('REVOKE ALL ON SCHEMA %s FROM PUBLIC', s);
  EXECUTE format('GRANT USAGE ON SCHEMA %s TO attendance_app, attendance_retention, attendance_purger', s);
  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %s FROM PUBLIC', s);
END $$;

-- The rights matrix (src/db/rights.ts). attendance_retention gets no table rights.
GRANT SELECT, INSERT, UPDATE ON users TO attendance_app;
GRANT SELECT, UPDATE, DELETE ON users TO attendance_purger;

GRANT SELECT, INSERT, UPDATE ON residents TO attendance_app;
GRANT SELECT, DELETE ON residents TO attendance_purger;

GRANT SELECT, INSERT, UPDATE ON rooms TO attendance_app;

GRANT SELECT, INSERT, UPDATE ON attendance_marks TO attendance_app;
GRANT SELECT, DELETE ON attendance_marks TO attendance_purger;

GRANT SELECT, INSERT ON attendance_corrections TO attendance_app;
GRANT SELECT, DELETE ON attendance_corrections TO attendance_purger;

GRANT SELECT, INSERT ON presence_reports TO attendance_app;
GRANT SELECT, DELETE ON presence_reports TO attendance_purger;

-- last_date because ending a range early shortens it. The trigger still allows
-- only cancelling or ending, once.
GRANT SELECT, INSERT ON excused_absences TO attendance_app;
GRANT UPDATE (last_date, cancelled_by, cancelled_at, ended_by, ended_at)
  ON excused_absences TO attendance_app;
GRANT SELECT, DELETE ON excused_absences TO attendance_purger;

GRANT SELECT, INSERT ON audit_log TO attendance_app;
GRANT SELECT, INSERT, DELETE ON audit_log TO attendance_purger;

GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO attendance_app;
GRANT SELECT, DELETE ON sessions TO attendance_purger;

GRANT SELECT, INSERT, UPDATE, DELETE ON login_failures TO attendance_app;
GRANT SELECT, DELETE ON login_failures TO attendance_purger;

GRANT SELECT, INSERT, UPDATE, DELETE ON known_devices TO attendance_app;
GRANT SELECT, DELETE ON known_devices TO attendance_purger;

-- DELETE only for the purger, TRUNCATE and UPDATE for nobody. Inside a function
-- owned by the purger, current_user is the purger. The owner is refused too, so a
-- mistaken manual DELETE fails.
CREATE OR REPLACE FUNCTION reject_audit_log_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'attendance_purger' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;

CREATE OR REPLACE FUNCTION reject_presence_report_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'attendance_purger' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'presence_reports is append-only';
END;
$$;

CREATE OR REPLACE FUNCTION reject_attendance_correction_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'attendance_purger' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'attendance_corrections is append-only';
END;
$$;

CREATE OR REPLACE FUNCTION reject_excused_absence_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'attendance_purger' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'excused_absences can not be deleted';
END;
$$;

CREATE FUNCTION reject_protected_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'attendance_purger' THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% is protected', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER attendance_marks_reject_delete
BEFORE DELETE ON attendance_marks
FOR EACH ROW EXECUTE FUNCTION reject_protected_delete();
CREATE TRIGGER attendance_marks_reject_truncate
BEFORE TRUNCATE ON attendance_marks
FOR EACH STATEMENT EXECUTE FUNCTION reject_protected_delete();

CREATE TRIGGER residents_reject_delete
BEFORE DELETE ON residents
FOR EACH ROW EXECUTE FUNCTION reject_protected_delete();
CREATE TRIGGER residents_reject_truncate
BEFORE TRUNCATE ON residents
FOR EACH STATEMENT EXECUTE FUNCTION reject_protected_delete();

CREATE TRIGGER users_reject_delete
BEFORE DELETE ON users
FOR EACH ROW EXECUTE FUNCTION reject_protected_delete();
CREATE TRIGGER users_reject_truncate
BEFORE TRUNCATE ON users
FOR EACH STATEMENT EXECUTE FUNCTION reject_protected_delete();
