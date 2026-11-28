# Avalatte sync server. Just FastAPI/uvicorn — the capture agent is a
# separate C#/.NET program (agent/) and the zone-data CLI (avalatte/) only
# runs on a maintainer's machine, so neither is part of this image.
FROM python:3.13-slim

WORKDIR /app

# Installed from a pinned list, and before the source is copied, so code-only
# changes reuse this layer instead of reinstalling everything.
COPY server/requirements.txt ./server/requirements.txt
RUN pip install --no-cache-dir -r server/requirements.txt

# Runs as an unprivileged user: the server only reads its own files and
# keeps everything else in memory, so it never needs root.
RUN useradd --system --no-create-home --uid 10001 avalatte

# Where the server snapshots rooms on shutdown and resumes them on the next
# start, so a redeploy doesn't wipe everyone's map (see AVALATTE_STATE_PATH
# in server/main.py). Owned by the server's user so a fresh named volume
# mounted here inherits that ownership; mount a volume here or the snapshot
# dies with the container.
RUN mkdir -p /app/state && chown avalatte /app/state
ENV AVALATTE_STATE_PATH=/app/state/rooms.json
# The admin portal's 90-day usage history (server/stats.py) lives on the same
# volume. Counts and room names only — see that module's docstring.
ENV AVALATTE_STATS_PATH=/app/state/stats.sqlite3

COPY server/ ./server/
# The zone list the web UI reads for search/detail/Add-Connection (chest and
# resource data included, already merged by `avalatte import-mapdata`) —
# baked in as starter data, same as the desktop build does. Re-running
# `avalatte fetch-zones` and rebuilding the image picks up a refresh; so does
# mounting a newer file over AVALATTE_ZONES_PATH and calling POST /zones/reload
# (only enabled when AVALATTE_ADMIN_TOKEN is set — send it as the
# X-Avalatte-Admin-Token header).
COPY data/zones.json ./data/zones.json
# The Royal/Outlands connection graph (avalatte build-static-map) behind
# Lookup's "Nearby" panel and the live Map's static-context overlay. Without
# this, both features silently no-op (empty graph, no anchors) rather than
# error, so it's easy to forget — refresh the same way as zones.json, via
# AVALATTE_STATIC_CONNECTIONS_PATH (there's no reload endpoint for this one,
# since the source has no stable URL to re-fetch from — see static_map.py).
COPY data/static_connections.json ./data/static_connections.json

# `server` isn't pip-installed (it's just a plain copied directory), so make
# it explicitly importable rather than relying on uvicorn's own cwd handling.
ENV PYTHONPATH=/app

EXPOSE 8420

USER avalatte

# Lets Docker/Portainer mark a hung server unhealthy (and `restart:
# unless-stopped` stacks show it) rather than only noticing a crashed one.
# Uses the image's own Python, so no curl/wget needs installing.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8420/healthz', timeout=4)"]

# The room snapshot is written during uvicorn's graceful shutdown (on the
# SIGTERM `docker stop` sends), so open WebSockets get a bounded time to close
# first — kept well inside the compose file's stop_grace_period so Docker
# never SIGKILLs the server before the snapshot is written.
CMD ["uvicorn", "server.main:app", "--host", "0.0.0.0", "--port", "8420", "--timeout-graceful-shutdown", "10"]
