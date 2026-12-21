-- Retention periods and the functions that delete (design section 5).
-- Runs as attendance_owner. The purger may create objects only while this
-- migration runs, so it can own the functions below.
DO $$ BEGIN
  EXECUTE format('GRANT CREATE ON SCHEMA %s TO attendance_purger', quote_ident(current_schema()));
END $$;
-- Pins the search path that SET search_path FROM CURRENT captures.
SELECT set_config('search_path', quote_ident(current_schema()) || ', pg_temp', true);

ALTER TABLE users ADD COLUMN erased_at timestamptz;
ALTER TABLE users ADD CHECK (erased_at IS NULL OR deactivated_at IS NOT NULL);

-- Whole days. No positivity CHECK on purpose: the functions refuse bad values,
-- and the tests set 0 and -5 as the owner to prove it.
CREATE TABLE retention_periods (
  kind text PRIMARY KEY CHECK (kind IN ('marks', 'corrections', 'reports', 'excuses', 'audit',
    'deactivated_residents', 'deactivated_staff', 'login_traces')),
  days integer NOT NULL,
  status text NOT NULL CHECK (status IN ('placeholder', 'approved'))
);
-- Placeholders only, not recommendations. Management decides the real values.
INSERT INTO retention_periods (kind, days, status) VALUES
  ('marks', 365, 'placeholder'), ('corrections', 365, 'placeholder'),
  ('reports', 90, 'placeholder'), ('excuses', 365, 'placeholder'),
  ('audit', 730, 'placeholder'), ('deactivated_residents', 180, 'placeholder'),
  ('deactivated_staff', 180, 'placeholder'), ('login_traces', 30, 'placeholder');
GRANT SELECT ON retention_periods TO attendance_app, attendance_purger;

ALTER TABLE audit_log DROP CONSTRAINT audit_log_action_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check CHECK (action IN (
  'account.bootstrapped', 'account.created', 'password.reset', 'password.changed',
  'password.change_failed', 'password.rate_limited',
  'login.succeeded', 'login.failed', 'login.rate_limited', 'logout', 'access.denied',
  'room.created', 'resident.created', 'resident.moved', 'attendance.corrected',
  'presence.reported_after_reset', 'presence.rate_limited',
  'account.deactivated', 'account.reactivated', 'account.role_changed',
  'room.updated', 'resident.renamed', 'absence.excused', 'absence.cancelled',
  'absence.ended', 'history.viewed',
  'retention.purged', 'account.exported', 'account.erased'));
ALTER TABLE audit_log DROP CONSTRAINT audit_log_actor_label_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_actor_label_check
  CHECK (actor_label IN ('cli:create-admin', 'cli:recover-admin', 'cli:retention'));

-- The check date that is open at `at`: a check runs from 06:00 Vienna time
-- until 06:00 the next day. Same rule as openCheckDate in src/check/check-day.ts.
CREATE FUNCTION open_check_date(at timestamptz) RETURNS date
LANGUAGE sql STABLE
SET search_path FROM CURRENT
AS $$
  SELECT (($1 AT TIME ZONE 'Europe/Vienna') - interval '6 hours')::date;
$$;

-- One row per stored period. Bad periods give NULL cut-offs, so comparisons
-- with them are never true and pages show nothing. 06:00 is never inside a
-- clock change in Vienna, so cutoff_at is always well defined.
CREATE FUNCTION retention_cutoffs(at timestamptz)
RETURNS TABLE (kind text, days integer, status text, cutoff_date date, cutoff_at timestamptz)
LANGUAGE sql STABLE
SET search_path FROM CURRENT
AS $$
  SELECT p.kind, p.days, p.status,
    CASE WHEN p.days > 0 THEN open_check_date($1) - p.days END,
    CASE WHEN p.days > 0
      THEN ((open_check_date($1) - p.days) + time '06:00') AT TIME ZONE 'Europe/Vienna' END
  FROM retention_periods p;
$$;

REVOKE EXECUTE ON FUNCTION open_check_date(timestamptz), retention_cutoffs(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION open_check_date(timestamptz), retention_cutoffs(timestamptz)
  TO attendance_app, attendance_purger;

-- The cut-off of one kind at now(). AR001: missing, AR002: not positive,
-- AR003: placeholder without p_allow_placeholder.
CREATE FUNCTION retention_period(p_kind text, p_allow_placeholder boolean)
RETURNS TABLE (cutoff_date date, cutoff_at timestamptz)
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
DECLARE
  v_period record;
BEGIN
  SELECT c.days, c.status, c.cutoff_date AS on_date, c.cutoff_at AS at_time INTO v_period
  FROM retention_cutoffs(now()) c WHERE c.kind = p_kind;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'retention period missing' USING ERRCODE = 'AR001';
  END IF;
  IF v_period.days <= 0 THEN
    RAISE EXCEPTION 'retention period not positive' USING ERRCODE = 'AR002';
  END IF;
  IF v_period.status = 'placeholder' AND p_allow_placeholder IS NOT TRUE THEN
    RAISE EXCEPTION 'retention period is a placeholder' USING ERRCODE = 'AR003';
  END IF;
  cutoff_date := v_period.on_date;
  cutoff_at := v_period.at_time;
  RETURN NEXT;
END;
$$;

-- Erases one account. The caller has locked and checked the target.
-- Residents lose every row about them; staff become an anonymous placeholder
-- so their marks, corrections and ranges keep pointing somewhere.
CREATE FUNCTION erase_account(p_target uuid, p_actor uuid, p_actor_label text) RETURNS void
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
DECLARE
  v_role text;
  v_resident uuid;
BEGIN
  SELECT u.role INTO v_role FROM users u WHERE u.id = p_target;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account to erase not found';
  END IF;
  SELECT r.id INTO v_resident FROM residents r WHERE r.user_id = p_target;

  IF v_resident IS NOT NULL THEN
    DELETE FROM attendance_corrections c WHERE c.resident_id = v_resident;
    DELETE FROM attendance_marks m WHERE m.resident_id = v_resident;
    DELETE FROM presence_reports p WHERE p.resident_id = v_resident;
    DELETE FROM excused_absences e WHERE e.resident_id = v_resident;
    DELETE FROM residents r WHERE r.id = v_resident;
    -- sessions and known_devices go with it by ON DELETE CASCADE.
    DELETE FROM users u WHERE u.id = p_target;
  ELSE
    LOOP
      BEGIN
        UPDATE users u SET
          username = 'geloescht-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
          password_hash = '!erased',
          must_change_password = false,
          temp_password_expires_at = NULL,
          temp_password_used_at = NULL,
          erased_at = now(),
          updated_at = now()
        WHERE u.id = p_target;
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        -- The random name is taken. Try another one.
      END;
    END LOOP;
    DELETE FROM sessions s WHERE s.user_id = p_target;
    DELETE FROM known_devices d WHERE d.user_id = p_target;
  END IF;

  INSERT INTO audit_log (action, actor_user_id, actor_label, target_user_id, details)
  VALUES ('account.erased', p_actor, p_actor_label, p_target, jsonb_build_object('role', v_role));
END;
$$;

-- Counts what purge_expired or erase_expired_accounts would delete now.
CREATE FUNCTION retention_count(p_kind text, p_allow_placeholder boolean)
RETURNS TABLE (cutoff date, matching bigint)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path FROM CURRENT
AS $$
DECLARE
  v_date date;
  v_at timestamptz;
  v_count bigint;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('attendance.retention:' || current_schema(), 0)) THEN
    RAISE EXCEPTION 'retention is running' USING ERRCODE = 'AR004';
  END IF;
  SELECT p.cutoff_date, p.cutoff_at INTO v_date, v_at FROM retention_period(p_kind, p_allow_placeholder) p;

  CASE p_kind
    WHEN 'marks' THEN
      SELECT count(*) INTO v_count FROM attendance_marks m WHERE m.check_date < v_date;
    WHEN 'corrections' THEN
      SELECT count(*) INTO v_count FROM attendance_corrections c WHERE c.check_date < v_date;
    WHEN 'reports' THEN
      SELECT count(*) INTO v_count FROM presence_reports r WHERE r.reported_at < v_at;
    WHEN 'excuses' THEN
      SELECT count(*) INTO v_count FROM excused_absences e WHERE e.last_date < v_date;
    WHEN 'audit' THEN
      SELECT count(*) INTO v_count FROM audit_log a WHERE a.occurred_at < v_at;
    WHEN 'login_traces' THEN
      SELECT (SELECT count(*) FROM sessions s WHERE s.last_seen_at < v_at)
        + (SELECT count(*) FROM login_failures f WHERE f.failed_at < v_at)
        + (SELECT count(*) FROM known_devices d WHERE d.last_used_at < v_at)
      INTO v_count;
    WHEN 'deactivated_residents' THEN
      SELECT count(*) INTO v_count FROM users u
      WHERE u.role = 'resident' AND u.deactivated_at < v_at AND u.erased_at IS NULL;
    WHEN 'deactivated_staff' THEN
      SELECT count(*) INTO v_count FROM users u
      WHERE u.role IN ('educator', 'administrator') AND u.deactivated_at < v_at AND u.erased_at IS NULL;
  END CASE;

  cutoff := v_date;
  matching := v_count;
  RETURN NEXT;
END;
$$;

-- Deletes the expired rows of one kind of data, and records how many.
CREATE FUNCTION purge_expired(p_kind text, p_allow_placeholder boolean)
RETURNS TABLE (cutoff date, purged bigint)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path FROM CURRENT
AS $$
DECLARE
  v_date date;
  v_at timestamptz;
  v_count bigint;
  v_part bigint;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('attendance.retention:' || current_schema(), 0)) THEN
    RAISE EXCEPTION 'retention is running' USING ERRCODE = 'AR004';
  END IF;
  SELECT p.cutoff_date, p.cutoff_at INTO v_date, v_at FROM retention_period(p_kind, p_allow_placeholder) p;

  CASE p_kind
    WHEN 'marks' THEN
      DELETE FROM attendance_marks m WHERE m.check_date < v_date;
      GET DIAGNOSTICS v_count = ROW_COUNT;
    WHEN 'corrections' THEN
      DELETE FROM attendance_corrections c WHERE c.check_date < v_date;
      GET DIAGNOSTICS v_count = ROW_COUNT;
    WHEN 'reports' THEN
      DELETE FROM presence_reports r WHERE r.reported_at < v_at;
      GET DIAGNOSTICS v_count = ROW_COUNT;
    WHEN 'excuses' THEN
      DELETE FROM excused_absences e WHERE e.last_date < v_date;
      GET DIAGNOSTICS v_count = ROW_COUNT;
    WHEN 'audit' THEN
      DELETE FROM audit_log a WHERE a.occurred_at < v_at;
      GET DIAGNOSTICS v_count = ROW_COUNT;
    WHEN 'login_traces' THEN
      DELETE FROM sessions s WHERE s.last_seen_at < v_at;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      DELETE FROM login_failures f WHERE f.failed_at < v_at;
      GET DIAGNOSTICS v_part = ROW_COUNT;
      v_count := v_count + v_part;
      DELETE FROM known_devices d WHERE d.last_used_at < v_at;
      GET DIAGNOSTICS v_part = ROW_COUNT;
      v_count := v_count + v_part;
    ELSE
      RAISE EXCEPTION 'kind not handled by purge_expired' USING ERRCODE = 'AR005';
  END CASE;

  INSERT INTO audit_log (action, actor_label, details)
  VALUES ('retention.purged', 'cli:retention',
    jsonb_build_object('kind', p_kind, 'cutoff', to_char(v_date, 'YYYY-MM-DD'), 'count', v_count));

  cutoff := v_date;
  purged := v_count;
  RETURN NEXT;
END;
$$;

-- Erases the accounts deactivated before the cut-off, like a manual erasure.
CREATE FUNCTION erase_expired_accounts(p_kind text, p_allow_placeholder boolean)
RETURNS TABLE (cutoff date, purged bigint)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path FROM CURRENT
AS $$
DECLARE
  v_date date;
  v_at timestamptz;
  v_roles text[];
  v_ids uuid[];
  v_id uuid;
  v_count bigint := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('attendance.retention:' || current_schema(), 0)) THEN
    RAISE EXCEPTION 'retention is running' USING ERRCODE = 'AR004';
  END IF;
  SELECT p.cutoff_date, p.cutoff_at INTO v_date, v_at FROM retention_period(p_kind, p_allow_placeholder) p;

  CASE p_kind
    WHEN 'deactivated_residents' THEN v_roles := ARRAY['resident'];
    WHEN 'deactivated_staff' THEN v_roles := ARRAY['educator', 'administrator'];
    ELSE
      RAISE EXCEPTION 'kind not handled by erase_expired_accounts' USING ERRCODE = 'AR005';
  END CASE;

  -- The administrator lock of stage 4a, then the targets, always in this order.
  PERFORM 1 FROM (
    SELECT u.id FROM users u
    WHERE u.role = 'administrator' AND u.deactivated_at IS NULL
    ORDER BY u.id FOR UPDATE
  ) administrators;
  -- FOR UPDATE checks the conditions again on rows changed meanwhile, so an
  -- account reactivated before the lock is skipped.
  SELECT coalesce(array_agg(t.id ORDER BY t.id), ARRAY[]::uuid[]) INTO v_ids FROM (
    SELECT u.id FROM users u
    WHERE u.role = ANY (v_roles) AND u.deactivated_at < v_at AND u.erased_at IS NULL
    ORDER BY u.id FOR UPDATE
  ) t;

  FOREACH v_id IN ARRAY v_ids LOOP
    PERFORM erase_account(v_id, NULL, 'cli:retention');
    v_count := v_count + 1;
  END LOOP;

  INSERT INTO audit_log (action, actor_label, details)
  VALUES ('retention.purged', 'cli:retention',
    jsonb_build_object('kind', p_kind, 'cutoff', to_char(v_date, 'YYYY-MM-DD'), 'count', v_count));

  cutoff := v_date;
  purged := v_count;
  RETURN NEXT;
END;
$$;

-- An administrator's erasure. Every check runs here, under the administrator
-- lock and the retention lock. Returns 'erased' or the reason for refusing.
CREATE FUNCTION erase_person(p_target uuid, p_actor uuid, p_confirm_username text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path FROM CURRENT
AS $$
DECLARE
  v_administrators uuid[];
  v_target record;
BEGIN
  IF p_target = p_actor THEN
    RETURN 'own_account';
  END IF;

  SELECT coalesce(array_agg(a.id ORDER BY a.id), ARRAY[]::uuid[]) INTO v_administrators FROM (
    SELECT u.id FROM users u
    WHERE u.role = 'administrator' AND u.deactivated_at IS NULL
    ORDER BY u.id FOR UPDATE
  ) a;
  IF p_actor IS NULL OR NOT (p_actor = ANY (v_administrators)) THEN
    RETURN 'actor_inactive';
  END IF;

  -- Only tried, never waited for, so an erasure can't wait on a retention run.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('attendance.retention:' || current_schema(), 0)) THEN
    RETURN 'busy';
  END IF;

  SELECT u.role, u.username, u.deactivated_at, u.erased_at INTO v_target
  FROM users u WHERE u.id = p_target FOR UPDATE;
  IF NOT FOUND OR v_target.erased_at IS NOT NULL THEN
    RETURN 'not_found';
  END IF;
  IF v_target.deactivated_at IS NULL THEN
    RETURN 'active';
  END IF;
  IF v_target.username IS DISTINCT FROM p_confirm_username THEN
    RETURN 'wrong_username';
  END IF;
  IF v_target.role = 'administrator' AND NOT EXISTS (
    SELECT 1 FROM users u
    WHERE u.role = 'administrator' AND u.deactivated_at IS NULL AND u.id <> p_target
  ) THEN
    RETURN 'last_administrator';
  END IF;

  PERFORM erase_account(p_target, p_actor, NULL);
  RETURN 'erased';
END;
$$;

ALTER FUNCTION retention_period(text, boolean) OWNER TO attendance_purger;
ALTER FUNCTION erase_account(uuid, uuid, text) OWNER TO attendance_purger;
ALTER FUNCTION retention_count(text, boolean) OWNER TO attendance_purger;
ALTER FUNCTION purge_expired(text, boolean) OWNER TO attendance_purger;
ALTER FUNCTION erase_expired_accounts(text, boolean) OWNER TO attendance_purger;
ALTER FUNCTION erase_person(uuid, uuid, text) OWNER TO attendance_purger;

REVOKE EXECUTE ON FUNCTION
  retention_period(text, boolean), erase_account(uuid, uuid, text),
  retention_count(text, boolean), purge_expired(text, boolean),
  erase_expired_accounts(text, boolean), erase_person(uuid, uuid, text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  retention_count(text, boolean), purge_expired(text, boolean), erase_expired_accounts(text, boolean)
TO attendance_retention;
GRANT EXECUTE ON FUNCTION erase_person(uuid, uuid, text) TO attendance_app;

DO $$ BEGIN
  EXECUTE format('REVOKE CREATE ON SCHEMA %s FROM attendance_purger', quote_ident(current_schema()));
END $$;
