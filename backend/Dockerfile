# Production image for Google Cloud Run.
# Small on purpose: Artifact Registry's free tier is 0.5 GB per billing account.

FROM python:3.14-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    PATH="/opt/venv/bin:$PATH"

COPY --from=ghcr.io/astral-sh/uv:0.12 /uv /bin/uv

WORKDIR /app

# Dependencies first so code changes don't invalidate the dependency layer.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY . .
RUN DJANGO_SECRET_KEY=collectstatic-only python manage.py collectstatic --noinput \
    && useradd --system --create-home app \
    && chown -R app /app

USER app
EXPOSE 8080

# I/O-bound workload (TomTom + Open-Meteo calls): one process, many threads.
CMD exec gunicorn config.wsgi:application \
    --bind 0.0.0.0:${PORT:-8080} \
    --workers 1 --threads 8 --worker-class gthread \
    --timeout 60 --graceful-timeout 10 \
    --access-logfile -
