#!/bin/sh
set -eu
python -m app.settings
python -m scripts.migrate
python -m scripts.seed
exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --no-access-log
