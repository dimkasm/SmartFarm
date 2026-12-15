FROM node:24-alpine AS web
WORKDIR /build
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 SMARTFARM_HTTP_HOST=0.0.0.0
WORKDIR /srv/smartfarm
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app/ app/
COPY scripts/ scripts/
COPY simulation/ simulation/
COPY sql/ sql/
COPY --from=web /build/dist frontend/dist/
USER 10001:10001
CMD ["sh", "scripts/start_backend.sh"]
