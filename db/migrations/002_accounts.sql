BEGIN;

CREATE TABLE livnext.accounts (
    email text PRIMARY KEY CHECK (email = lower(email) AND length(email) <= 254),
    tenant_id uuid NOT NULL,
    principal_id uuid NOT NULL,
    password_digest text NOT NULL CHECK (password_digest ~ '^[0-9a-f]{32}:[0-9a-f]{128}$'),
    login_window timestamptz NOT NULL DEFAULT clock_timestamp(),
    login_attempts integer NOT NULL DEFAULT 0 CHECK (login_attempts >= 0),
    UNIQUE (tenant_id, principal_id),
    FOREIGN KEY (tenant_id, principal_id)
        REFERENCES livnext.memberships(tenant_id, principal_id) ON DELETE CASCADE
);
REVOKE ALL ON livnext.accounts FROM PUBLIC;

CREATE FUNCTION livnext.register_account(account_email text, digest text, session_hash text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $register$
DECLARE
    new_tenant uuid;
    new_principal uuid := gen_random_uuid();
BEGIN
    INSERT INTO livnext.tenants DEFAULT VALUES RETURNING id INTO new_tenant;
    INSERT INTO livnext.memberships (tenant_id, principal_id) VALUES (new_tenant, new_principal);
    INSERT INTO livnext.accounts (email, tenant_id, principal_id, password_digest)
    VALUES (account_email, new_tenant, new_principal, digest);
    INSERT INTO livnext.sessions (token_hash, tenant_id, principal_id, expires_at)
    VALUES (session_hash, new_tenant, new_principal, clock_timestamp() + interval '7 days');
END;
$register$;

CREATE FUNCTION livnext.begin_account_login(account_email text)
RETURNS TABLE (password_digest text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $login$
    UPDATE livnext.accounts AS a
    SET login_attempts = CASE WHEN a.login_window <= statement_timestamp() - interval '15 minutes'
                         THEN 1 ELSE a.login_attempts + 1 END,
        login_window = CASE WHEN a.login_window <= statement_timestamp() - interval '15 minutes'
                       THEN statement_timestamp() ELSE a.login_window END
    FROM livnext.memberships AS m
    WHERE a.email = account_email AND (m.tenant_id, m.principal_id) = (a.tenant_id, a.principal_id)
      AND m.enabled AND (a.login_attempts < 10 OR a.login_window <= statement_timestamp() - interval '15 minutes')
    RETURNING a.password_digest
$login$;

CREATE FUNCTION livnext.open_account_session(account_email text, verified_digest text, session_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $open$
DECLARE
    account_tenant uuid;
    account_principal uuid;
BEGIN
    UPDATE livnext.accounts AS a SET login_attempts = 0, login_window = clock_timestamp()
    FROM livnext.memberships AS m
    WHERE a.email = account_email AND a.password_digest = verified_digest
      AND (m.tenant_id, m.principal_id) = (a.tenant_id, a.principal_id) AND m.enabled
    RETURNING a.tenant_id, a.principal_id INTO account_tenant, account_principal;
    IF NOT FOUND THEN RETURN false; END IF;
    INSERT INTO livnext.sessions (token_hash, tenant_id, principal_id, expires_at)
    VALUES (session_hash, account_tenant, account_principal, clock_timestamp() + interval '7 days');
    RETURN true;
END;
$open$;

CREATE FUNCTION livnext.revoke_account_session(session_hash text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $revoke$
    UPDATE livnext.sessions AS s SET revoked_at = clock_timestamp()
    FROM livnext.accounts AS a
    WHERE s.token_hash = session_hash AND s.revoked_at IS NULL
      AND (a.tenant_id, a.principal_id) = (s.tenant_id, s.principal_id)
$revoke$;

REVOKE ALL ON FUNCTION livnext.register_account(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION livnext.begin_account_login(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION livnext.open_account_session(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION livnext.revoke_account_session(text) FROM PUBLIC;

COMMIT;
