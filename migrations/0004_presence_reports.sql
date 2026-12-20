CREATE TABLE presence_reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resident_id uuid NOT NULL REFERENCES residents (id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('left', 'returned')),
  reported_at timestamptz NOT NULL
);
CREATE INDEX presence_reports_resident_idx
  ON presence_reports (resident_id, reported_at DESC, id DESC);

CREATE FUNCTION reject_presence_report_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'presence_reports is append-only';
END;
$$;
CREATE TRIGGER presence_reports_reject_update_delete
BEFORE UPDATE OR DELETE ON presence_reports
FOR EACH ROW EXECUTE FUNCTION reject_presence_report_mutation();
CREATE TRIGGER presence_reports_reject_truncate
BEFORE TRUNCATE ON presence_reports
FOR EACH STATEMENT EXECUTE FUNCTION reject_presence_report_mutation();

ALTER TABLE audit_log DROP CONSTRAINT audit_log_action_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check CHECK (action IN (
  'account.bootstrapped', 'account.created', 'password.reset', 'password.changed',
  'password.change_failed', 'password.rate_limited',
  'login.succeeded', 'login.failed', 'login.rate_limited', 'logout', 'access.denied',
  'room.created', 'resident.created', 'resident.moved', 'attendance.corrected',
  'presence.reported_after_reset', 'presence.rate_limited'));
