-- Ending a running range early. The past days stay excused: only last_date is
-- shortened, once, together with who did it and when. The audit log keeps the
-- dates as they were first recorded.
ALTER TABLE excused_absences
  ADD COLUMN ended_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  ADD COLUMN ended_at timestamptz,
  ADD CHECK ((ended_by IS NULL) = (ended_at IS NULL)),
  ADD CHECK (ended_at IS NULL OR cancelled_at IS NULL);

CREATE OR REPLACE FUNCTION guard_excused_absence_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL
     OR OLD.ended_at IS NOT NULL
     OR (NEW.cancelled_at IS NULL) = (NEW.ended_at IS NULL)
     OR (NEW.id, NEW.resident_id, NEW.first_date, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.resident_id, OLD.first_date, OLD.created_by, OLD.created_at)
     OR (NEW.cancelled_at IS NOT NULL AND NEW.last_date <> OLD.last_date)
     OR (NEW.ended_at IS NOT NULL AND NEW.last_date >= OLD.last_date)
  THEN
    RAISE EXCEPTION 'excused_absences can only be cancelled or ended early, once';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE audit_log DROP CONSTRAINT audit_log_action_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check CHECK (action IN (
  'account.bootstrapped', 'account.created', 'password.reset', 'password.changed',
  'password.change_failed', 'password.rate_limited',
  'login.succeeded', 'login.failed', 'login.rate_limited', 'logout', 'access.denied',
  'room.created', 'resident.created', 'resident.moved', 'attendance.corrected',
  'presence.reported_after_reset', 'presence.rate_limited',
  'account.deactivated', 'account.reactivated', 'account.role_changed',
  'room.updated', 'resident.renamed', 'absence.excused', 'absence.cancelled',
  'absence.ended', 'history.viewed'));
