import logging

import psycopg

from app.settings import briefing_reading_max_age_minutes
from app.telegram.bot import TelegramAPIError, TelegramBot, TelegramSettings


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    try:
        settings = TelegramSettings.from_env()
        briefing_reading_max_age_minutes()
        TelegramBot(settings).run()
    except KeyboardInterrupt:
        return
    except (RuntimeError, psycopg.Error, TelegramAPIError) as exc:
        # Exception messages from HTTP clients can contain the token-bearing Bot API URL.
        logging.getLogger(__name__).error("Telegram bot stopped (%s)", type(exc).__name__)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
