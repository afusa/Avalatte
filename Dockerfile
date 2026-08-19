# Avalatte guild sync server. Just FastAPI/uvicorn — the desktop app's
# screen-capture and OCR dependencies (PySide6, opencv, mss, winocr) live in
# the top-level pyproject.toml but are irrelevant here and deliberately not
# installed, so this image stays small.
FROM python:3.13-slim

WORKDIR /app

RUN pip install --no-cache-dir fastapi "uvicorn[standard]"

COPY server/ ./server/
# The zone list the web UI reads for search/detail/Add-Connection (chest and
# resource data included, already merged by `avalatte import-mapdata`) —
# baked in as starter data, same as the desktop build does. Re-running
# `avalatte fetch-zones` and rebuilding the image picks up a refresh; so does
# mounting a newer file over AVALATTE_ZONES_PATH and calling POST /zones/reload.
COPY data/zones.json ./data/zones.json

# `server` isn't pip-installed (it's just a plain copied directory), so make
# it explicitly importable rather than relying on uvicorn's own cwd handling.
ENV PYTHONPATH=/app

EXPOSE 8420

# Rooms (connections, presence, passwords) are in-memory only and temporary
# by design — see server/main.py's module docstring — so there's nothing
# here to persist across a restart or back with a volume.
CMD ["uvicorn", "server.main:app", "--host", "0.0.0.0", "--port", "8420"]
