-- SAMOEDRA ONE multi-user foundation (Cloudflare D1 / SQLite)
-- Additive proposal only. NOT applied to production.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS business_accounts (
 id TEXT PRIMARY KEY,
 business_name TEXT NOT NULL CHECK(length(trim(business_name)) BETWEEN 1 AND 160),
 slug TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','closed')),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_users (
 id TEXT PRIMARY KEY, email TEXT NOT NULL, email_normalized TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL,
 display_name TEXT NOT NULL CHECK(length(trim(display_name)) BETWEEN 1 AND 120),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','locked','disabled')),
 email_verified_at TEXT, password_changed_at TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS business_memberships (
 business_id TEXT NOT NULL, user_id TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('owner','admin','manager','cashier','sales','warehouse','viewer')),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','invited','suspended')),
 invited_by TEXT, joined_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY (business_id,user_id),
 FOREIGN KEY (business_id) REFERENCES business_accounts(id) ON DELETE RESTRICT,
 FOREIGN KEY (user_id) REFERENCES app_users(id) ON DELETE RESTRICT,
 FOREIGN KEY (invited_by) REFERENCES app_users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS user_sessions (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
 csrf_hash TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
 revoked_at TEXT, created_at TEXT NOT NULL,
 FOREIGN KEY (user_id) REFERENCES app_users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS business_invitations (
 id TEXT PRIMARY KEY, business_id TEXT NOT NULL, email_normalized TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('admin','manager','cashier','sales','warehouse','viewer')),
 token_hash TEXT NOT NULL UNIQUE, invited_by TEXT NOT NULL, expires_at TEXT NOT NULL,
 accepted_at TEXT, revoked_at TEXT, created_at TEXT NOT NULL,
 FOREIGN KEY (business_id) REFERENCES business_accounts(id) ON DELETE CASCADE,
 FOREIGN KEY (invited_by) REFERENCES app_users(id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS auth_rate_limits (
 key TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
 window_started_at TEXT NOT NULL, blocked_until TEXT
);
CREATE TABLE IF NOT EXISTS audit_events (
 id TEXT PRIMARY KEY, business_id TEXT NOT NULL, actor_user_id TEXT,
 action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT,
 request_id TEXT, details_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL,
 FOREIGN KEY (business_id) REFERENCES business_accounts(id) ON DELETE RESTRICT,
 FOREIGN KEY (actor_user_id) REFERENCES app_users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS idempotency_keys (
 business_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, actor_user_id TEXT NOT NULL,
 request_hash TEXT NOT NULL, response_json TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
 PRIMARY KEY (business_id,idempotency_key),
 FOREIGN KEY (business_id) REFERENCES business_accounts(id) ON DELETE CASCADE,
 FOREIGN KEY (actor_user_id) REFERENCES app_users(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_memberships_user ON business_memberships(user_id,status);
CREATE INDEX IF NOT EXISTS idx_sessions_user_expiry ON user_sessions(user_id,expires_at);
CREATE INDEX IF NOT EXISTS idx_invitations_business_expiry ON business_invitations(business_id,expires_at);
CREATE INDEX IF NOT EXISTS idx_audit_business_created ON audit_events(business_id,created_at);
CREATE INDEX IF NOT EXISTS idx_idempotency_expiry ON idempotency_keys(expires_at);
