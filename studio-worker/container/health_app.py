"""CADSI Studio container, R&D pass: health only. No document create/edit/import API.

GET /health  -> {"ok": true}                (cheap, no CAD import; used for wake checks)
GET /kernel  -> imports cadquery/OCP + the CADSI CAD modules and builds a tiny test solid in memory.
Nothing is stored; the container disk is wiped when it sleeps.
"""
import os
import sys
import tempfile
import time
import traceback

from fastapi import FastAPI

BOOTED = time.time()
app = FastAPI(title="CADSI Studio (R&D health)", docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
def health():
    return {"ok": True, "uptime_s": round(time.time() - BOOTED, 1), "python": sys.version.split()[0]}


def _step(name, fn, out):
    t = time.time()
    try:
        out[name] = {"ok": True, "detail": fn(), "s": round(time.time() - t, 2)}
    except Exception as exc:  # report, never fake
        out[name] = {"ok": False, "error": f"{type(exc).__name__}: {exc}",
                     "trace": traceback.format_exc()[-1500:], "s": round(time.time() - t, 2)}


@app.get("/kernel")
def kernel():
    out = {}

    def ocp():
        import OCP  # noqa: F401
        from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
        return {"box_valid": not BRepPrimAPI_MakeBox(1, 2, 3).Shape().IsNull()}

    def cq():
        import cadquery
        solid = cadquery.Workplane("XY").box(10, 20, 30).faces(">Z").hole(4).val()
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.step")
            cadquery.exporters.export(solid, path)
            size = os.path.getsize(path)
        return {"version": getattr(cadquery, "__version__", "?"), "volume_mm3": round(solid.Volume(), 2),
                "valid": solid.isValid(), "step_bytes": size}

    def cadsi_modules():
        import importlib
        names = ["steve_desktop.cad_kernel", "steve_desktop.cad_document", "steve_desktop.cad_service",
                 "steve_desktop.cad_worker", "modeling.api", "steve_desktop.cad_server"]
        for n in names:
            importlib.import_module(n)
        return {"imported": names}

    def local_cad_server():
        # Start the real LocalCadServer on loopback inside the container, in a throwaway folder, and stop it.
        from steve_desktop.cad_server import LocalCadServer
        import urllib.request
        with tempfile.TemporaryDirectory() as d:
            server = LocalCadServer(d)
            for _ in range(50):
                if server.server.started:
                    break
                time.sleep(0.1)
            started = bool(server.server.started)
            server.server.should_exit = True
            server.thread.join(timeout=5)
        return {"started_on_loopback": started}

    _step("ocp", ocp, out)
    _step("cadquery", cq, out)
    _step("cadsi_modules", cadsi_modules, out)
    _step("local_cad_server", local_cad_server, out)
    out["kernel_ok"] = all(v["ok"] for v in out.values() if isinstance(v, dict))
    try:
        from steve_desktop.cad_resources import available_cpus
        out["cpus"] = available_cpus()
    except Exception:
        out["cpus"] = os.cpu_count()
    out["host_cpus"] = os.cpu_count()
    return out
