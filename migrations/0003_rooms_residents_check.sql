CREATE TABLE rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 40),
  position integer NOT NULL UNIQUE CHECK (position BETWEEN 1 AND 9999),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE residents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE RESTRICT,
  first_name text NOT NULL CHECK (char_length(first_name) BETWEEN 1 AND 60),
  family_name text NOT NULL CHECK (char_length(family_name) BETWEEN 1 AND 60),
  room_id uuid NOT NULL REFERENCES rooms (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX residents_room_id_idx ON residents (room_id);

CREATE FUNCTION residents_require_resident_role() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.user_id AND role = 'resident'
  ) THEN
    RAISE EXCEPTION 'resident records require a resident account'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER residents_require_resident_role
BEFORE INSERT OR UPDATE OF user_id ON residents
FOR EACH ROW EXECUTE FUNCTION residents_require_resident_role();

CREATE TABLE attendance_marks (
  check_date date NOT NULL,
  resident_id uuid NOT NULL REFERENCES residents (id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('present', 'absent')),
  version integer NOT NULL CHECK (version >= 1),
  marked_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  marked_at timestamptz NOT NULL,
  PRIMARY KEY (check_date, resident_id)
);

ALTER TABLE audit_log DROP CONSTRAINT audit_log_action_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check CHECK (action IN (
  'account.bootstrapped', 'account.created', 'password.reset', 'password.changed',
  'password.change_failed', 'password.rate_limited',
  'login.succeeded', 'login.failed', 'login.rate_limited', 'logout', 'access.denied',
  'room.created', 'resident.created', 'resident.moved', 'attendance.corrected'));
