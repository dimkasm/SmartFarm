#!/bin/sh
set -eu
python -m app.settings
python -m scripts.migrate
python -m scripts.seed
exec uvicorn app.main:app --host "${SMARTFARM_HTTP_HOST:-127.0.0.1}" --port "${HTTP_PORT:-8000}" --no-access-log
