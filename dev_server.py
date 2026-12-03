import http.server
import json
import math
import os
from pathlib import Path
import tempfile
import threading

ROOT = Path(__file__).resolve().parent
SETTINGS_FILE = ROOT / "smoke-settings.json"
HOST = "127.0.0.1"
PORT = 8000
MAX_BODY_BYTES = 8192
ALLOWED_HOSTS = {f"{HOST}:{PORT}", f"localhost:{PORT}", HOST, "localhost"}
ALLOWED_ORIGINS = {f"http://{HOST}:{PORT}", f"http://localhost:{PORT}"}
WRITE_LOCK = threading.Lock()

NUMERIC_BOUNDS = {
    "glowIntensity": (0.0, 5.0, False),
    "oxygenLevel": (0.0, 2.0, False),
    "smokeDensityMin": (0, 2000, True),
    "smokeDensityMax": (0, 2000, True),
    "smokeRadiusMin": (0.05, 2.00, False),
    "smokeRadiusMax": (0.05, 2.00, False),
    "smokeOpacityMin": (0.05, 2.00, False),
    "smokeOpacityMax": (0.05, 2.00, False),
    "smokeSpacingMin": (0.0, 0.60, False),
    "smokeSpacingMax": (0.0, 0.60, False),
    "windStrength": (0.0, 2.0, False),
    "windChangeMin": (1.0, 30.0, False),
    "windChangeMax": (1.0, 30.0, False),
    "windDirectionDeg": (0.0, 360.0, False),
    "windSpreadDeg": (0.0, 180.0, False),
}

RANGE_PAIRS = (
    ("smokeDensityMin", "smokeDensityMax"),
    ("smokeRadiusMin", "smokeRadiusMax"),
    ("smokeOpacityMin", "smokeOpacityMax"),
    ("smokeSpacingMin", "smokeSpacingMax"),
    ("windChangeMin", "windChangeMax"),
)

OPTIONAL_DEFAULTS = {
    "oxygenLevel": 1.0,
    "windDirectionDeg": 0.0,
    "windSpreadDeg": 180.0,
}

REQUIRED_KEYS = (set(NUMERIC_BOUNDS) | {"enableMovement"}) - set(OPTIONAL_DEFAULTS)
ALLOWED_KEYS = REQUIRED_KEYS | set(OPTIONAL_DEFAULTS)


def reject_non_finite(token):
    raise ValueError(f"Invalid JSON number constant: {token}")


def validate_and_normalize(data):
    if not isinstance(data, dict):
        raise ValueError("Settings payload must be a JSON object")
    unknown = set(data) - ALLOWED_KEYS
    if unknown:
        raise ValueError(f"Unsupported keys: {sorted(unknown)}")
    missing = REQUIRED_KEYS - set(data)
    if missing:
        raise ValueError(f"Missing keys: {sorted(missing)}")

    merged = {**OPTIONAL_DEFAULTS, **data}
    normalized = {}
    if not isinstance(merged["enableMovement"], bool):
        raise ValueError("enableMovement must be a boolean")
    normalized["enableMovement"] = merged["enableMovement"]

    for key, (lo, hi, is_int) in NUMERIC_BOUNDS.items():
        val = merged[key]
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            raise ValueError(f"{key} must be a finite number")
        fval = float(val)
        if not math.isfinite(fval):
            raise ValueError(f"{key} must be finite")
        clamped = min(hi, max(lo, fval))
        normalized[key] = int(round(clamped)) if is_int else round(clamped, 4)

    if normalized["windDirectionDeg"] >= 360.0:
        normalized["windDirectionDeg"] = 0.0

    for min_key, max_key in RANGE_PAIRS:
        if normalized[min_key] > normalized[max_key]:
            normalized[min_key], normalized[max_key] = normalized[max_key], normalized[min_key]

    return normalized


class DevRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def send_json(self, status, payload):
        body = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path != "/api/save-settings":
            self.send_json(404, {"ok": False, "error": "Not found"})
            return

        host = (self.headers.get("Host") or "").strip().lower()
        if host not in ALLOWED_HOSTS:
            self.send_json(403, {"ok": False, "error": "Invalid Host header"})
            return

        origin = self.headers.get("Origin")
        if origin is not None and origin.strip().lower() not in ALLOWED_ORIGINS:
            self.send_json(403, {"ok": False, "error": "Invalid Origin header"})
            return

        ctype = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if ctype != "application/json":
            self.send_json(415, {"ok": False, "error": "Content-Type must be application/json"})
            return

        try:
            length = int(self.headers.get("Content-Length") or "-1")
        except ValueError:
            self.send_json(400, {"ok": False, "error": "Invalid Content-Length"})
            return
        if length <= 0 or length > MAX_BODY_BYTES:
            self.send_json(400, {"ok": False, "error": "Payload size out of range"})
            return

        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"), parse_constant=reject_non_finite)
            normalized = validate_and_normalize(parsed)
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
            self.send_json(400, {"ok": False, "error": str(exc)})
            return

        serialized = json.dumps(normalized, ensure_ascii=False, indent=2) + "\n"
        tmp_path = None
        try:
            with WRITE_LOCK:
                with tempfile.NamedTemporaryFile(
                    mode="w",
                    encoding="utf-8",
                    newline="\n",
                    dir=ROOT,
                    prefix=".smoke-settings-",
                    suffix=".tmp",
                    delete=False,
                ) as tmp:
                    tmp_path = tmp.name
                    tmp.write(serialized)
                    tmp.flush()
                    os.fsync(tmp.fileno())
                os.replace(tmp_path, SETTINGS_FILE)
                tmp_path = None
        except OSError as exc:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
            self.send_json(500, {"ok": False, "error": str(exc)})
            return

        self.send_json(200, {"ok": True, "saved": SETTINGS_FILE.name, "settings": normalized})


if __name__ == "__main__":
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    server = http.server.ThreadingHTTPServer((HOST, PORT), DevRequestHandler)
    print(f"Serving {ROOT} on http://{HOST}:{PORT}/", flush=True)
    server.serve_forever()
