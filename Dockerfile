# Stage 1: Build Next.js 16 static frontend assets (out/)
FROM node:22-alpine AS frontend-builder
WORKDIR /frontend

COPY package.json package-lock.json ./
RUN npm ci

COPY public ./public
COPY src ./src
COPY next.config.ts tsconfig.json eslint.config.mjs ./

ENV NEXT_STATIC_EXPORT=1
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# Stage 2: Python 3.12 FastAPI + Google ADK + Gemini Live 1 unified runtime
FROM python:3.12-slim AS runtime
COPY --from=ghcr.io/astral-sh/uv:0.6.6 /uv /uvx /bin/

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONUTF8=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    ENV=production \
    STORAGE_BACKEND=gcp \
    STATIC_DIR=/app/static \
    PORT=8080

WORKDIR /app

COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY backend/app ./app
COPY --from=frontend-builder /frontend/out ./static

RUN useradd --create-home --uid 10001 appuser && chown -R appuser:appuser /app
USER appuser

EXPOSE 8080

CMD ["sh", "-c", "exec /app/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080} --proxy-headers --forwarded-allow-ips=*"]
