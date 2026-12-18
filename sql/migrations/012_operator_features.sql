CREATE TABLE operator_features (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    assistant_avatar boolean NOT NULL DEFAULT false,
    ai_reports boolean NOT NULL DEFAULT true,
    telegram_bot boolean NOT NULL DEFAULT true,
    telegram_alert_floor bigint NOT NULL DEFAULT 0 CHECK (telegram_alert_floor >= 0)
);

INSERT INTO operator_features (singleton) VALUES (true);
