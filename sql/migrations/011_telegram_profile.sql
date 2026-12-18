CREATE TABLE telegram_profile_links (
    chat_id bigint PRIMARY KEY CHECK (chat_id > 0),
    operator_name text NOT NULL,
    telegram_username text,
    connected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    disconnected_at timestamptz
);

CREATE UNIQUE INDEX ux_telegram_active_profile_link
    ON telegram_profile_links (operator_name) WHERE disconnected_at IS NULL;

CREATE TABLE telegram_profile_requests (
    operator_name text PRIMARY KEY,
    request_id uuid NOT NULL UNIQUE,
    code_hash bytea NOT NULL UNIQUE,
    session_hash bytea NOT NULL,
    bot_username text NOT NULL,
    expires_at timestamptz NOT NULL,
    chat_id bigint CHECK (chat_id > 0),
    telegram_username text
);
