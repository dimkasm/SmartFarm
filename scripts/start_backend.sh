#!/bin/sh
set -eu
python -m app.settings
python -m scripts.migrate
python -m scripts.seed
python -m scripts.import_cartagena_archive --bundled --if-empty || echo "Climate archive unavailable. See import log." >&2
exec uvicorn app.main:app --host "${SMARTFARM_HTTP_HOST:-127.0.0.1}" --port "${HTTP_PORT:-8000}" --no-access-log
