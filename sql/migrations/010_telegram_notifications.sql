CREATE TABLE telegram_bot_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    next_update_id bigint NOT NULL DEFAULT 0 CHECK (next_update_id >= 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO telegram_bot_state (singleton) VALUES (true);

CREATE TABLE telegram_chat_preferences (
    chat_id bigint PRIMARY KEY CHECK (chat_id > 0),
    selected_farm_id bigint REFERENCES farms ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE telegram_farm_subscriptions (
    chat_id bigint NOT NULL REFERENCES telegram_chat_preferences ON DELETE CASCADE,
    farm_id bigint NOT NULL REFERENCES farms ON DELETE CASCADE,
    after_alert_id bigint NOT NULL DEFAULT 0 CHECK (after_alert_id >= 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (chat_id, farm_id)
);

CREATE INDEX ix_telegram_subscriptions_farm ON telegram_farm_subscriptions (farm_id, after_alert_id);

CREATE TABLE telegram_alert_deliveries (
    chat_id bigint NOT NULL CHECK (chat_id > 0),
    alert_id bigint NOT NULL REFERENCES alerts ON DELETE CASCADE,
    delivered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (chat_id, alert_id)
);

CREATE INDEX ix_critical_alerts_by_farm ON alerts (farm_id, id) WHERE severity = 'CRITICAL';
