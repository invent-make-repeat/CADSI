# CADSI Studio container: CAD SI CAD server (LocalCadServer) + CAD engine (Python 3.13 + CadQuery/OCP). Storage is R2 via the Durable Object.
FROM python:3.13-slim-trixie
RUN apt-get update && apt-get install -y --no-install-recommends tini git libgl1 libglib2.0-0 libxrender1 libxext6 libsm6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/cadsi
COPY container/requirements-server.txt /opt/cadsi/requirements-server.txt
RUN pip install --no-cache-dir -r /opt/cadsi/requirements-server.txt
# The /docs tree beside a project (tools/steve-docs, synced from the fork) renders Markdown; PyYAML is already installed.
RUN pip install --no-cache-dir Markdown==3.11.3
# Synced from the fork by sync-app.sh (src/steve_desktop + vendor/modeling); no fork change needed.
COPY container/app/ /opt/cadsi/
# The sketch solver (vendor/steve_sketch.py) runs the unmodified upstream WASM solver under Node, as the desktop app does
# with its bundled Node: steve_sketch looks for vendor/solver/node first. Same Node.js release the desktop app pins.
COPY --from=node:24.13.0-trixie-slim /usr/local/bin/node /opt/cadsi/vendor/solver/node
RUN /opt/cadsi/vendor/solver/node --version
COPY container/health_app.py /opt/cadsi/health_app.py
COPY container/server_app.py /opt/cadsi/server_app.py
# The image version (test/gen-image-version.py): reported on /health so the Worker can replace an older running image.
COPY container/image-version.txt /opt/cadsi/image-version.txt
# The CAD worker subprocesses get a minimal environment (no PYTHONPATH), so put the app on the path with a .pth file.
RUN python -c "import site; open(site.getsitepackages()[0] + '/cadsi.pth', 'w').write('/opt/cadsi/src\n/opt/cadsi/vendor\n')"
ENV PYTHONPATH=/opt/cadsi/src:/opt/cadsi/vendor:/opt/cadsi PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 CADSI_DATA=/data/CADSI HOME=/data CADSI_CPUS=4
EXPOSE 8080
# tini is PID 1: the CAD process guardian refuses to run when its parent is PID 1 (it treats that as an orphan).
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["python", "-m", "uvicorn", "server_app:app", "--host", "0.0.0.0", "--port", "8080", "--log-level", "warning"]
