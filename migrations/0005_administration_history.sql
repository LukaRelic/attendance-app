-- Deactivation (proposal: 1a). NULL means active.
ALTER TABLE users ADD COLUMN deactivated_at timestamptz;

-- A resident record must keep a resident account. Other role changes are
-- allowed here; the application limits them to educator <-> administrator.
CREATE FUNCTION users_keep_resident_role() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role <> 'resident' AND EXISTS (SELECT 1 FROM residents WHERE user_id = NEW.id) THEN
    RAISE EXCEPTION 'accounts of resident records must keep the resident role'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER users_keep_resident_role
BEFORE UPDATE OF role ON users
FOR EACH ROW EXECUTE FUNCTION users_keep_resident_role();

-- Corrections (5a). Append-only.
CREATE TABLE attendance_corrections (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  check_date date NOT NULL,
  resident_id uuid NOT NULL REFERENCES residents (id) ON DELETE RESTRICT,
  from_state text NOT NULL CHECK (from_state IN ('present', 'absent')),
  to_state text NOT NULL CHECK (to_state IN ('present', 'absent')),
  reason text NOT NULL CHECK (reason IN ('mistap', 'returned_later', 'other')),
  previous_marked_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  corrected_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  corrected_at timestamptz NOT NULL,
  CHECK (from_state <> to_state)
);
CREATE INDEX attendance_corrections_date_idx
  ON attendance_corrections (check_date, corrected_at, id);

CREATE FUNCTION reject_attendance_correction_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'attendance_corrections is append-only';
END;
$$;
CREATE TRIGGER attendance_corrections_reject_update_delete
BEFORE UPDATE OR DELETE ON attendance_corrections
FOR EACH ROW EXECUTE FUNCTION reject_attendance_correction_mutation();
CREATE TRIGGER attendance_corrections_reject_truncate
BEFORE TRUNCATE ON attendance_corrections
FOR EACH STATEMENT EXECUTE FUNCTION reject_attendance_correction_mutation();

-- Excused absences (4a). Only the cancellation may be set, once.
CREATE TABLE excused_absences (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resident_id uuid NOT NULL REFERENCES residents (id) ON DELETE RESTRICT,
  first_date date NOT NULL,
  last_date date NOT NULL,
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  cancelled_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  cancelled_at timestamptz,
  CHECK (last_date >= first_date),
  CHECK (last_date - first_date <= 30),
  CHECK ((cancelled_by IS NULL) = (cancelled_at IS NULL))
);
CREATE INDEX excused_absences_resident_idx
  ON excused_absences (resident_id, first_date, last_date);

CREATE FUNCTION guard_excused_absence_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL
     OR NEW.cancelled_at IS NULL
     OR (NEW.id, NEW.resident_id, NEW.first_date, NEW.last_date, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.resident_id, OLD.first_date, OLD.last_date, OLD.created_by, OLD.created_at)
  THEN
    RAISE EXCEPTION 'excused_absences can only be cancelled, once';
  END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION reject_excused_absence_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'excused_absences can not be deleted';
END;
$$;
CREATE TRIGGER excused_absences_guard_update
BEFORE UPDATE ON excused_absences
FOR EACH ROW EXECUTE FUNCTION guard_excused_absence_update();
CREATE TRIGGER excused_absences_reject_delete
BEFORE DELETE ON excused_absences
FOR EACH ROW EXECUTE FUNCTION reject_excused_absence_delete();
CREATE TRIGGER excused_absences_reject_truncate
BEFORE TRUNCATE ON excused_absences
FOR EACH STATEMENT EXECUTE FUNCTION reject_excused_absence_delete();

ALTER TABLE audit_log DROP CONSTRAINT audit_log_action_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check CHECK (action IN (
  'account.bootstrapped', 'account.created', 'password.reset', 'password.changed',
  'password.change_failed', 'password.rate_limited',
  'login.succeeded', 'login.failed', 'login.rate_limited', 'logout', 'access.denied',
  'room.created', 'resident.created', 'resident.moved', 'attendance.corrected',
  'presence.reported_after_reset', 'presence.rate_limited',
  'account.deactivated', 'account.reactivated', 'account.role_changed',
  'room.updated', 'resident.renamed', 'absence.excused', 'absence.cancelled',
  'history.viewed'));
