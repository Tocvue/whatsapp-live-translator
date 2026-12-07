#!/usr/bin/env python3
"""Small WSGI license service for the WhatsApp translator extension.

Run behind an HTTPS reverse proxy. Secrets are supplied through environment
variables and are never written into the SQLite database.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
import uuid
from pathlib import Path
from socketserver import ThreadingMixIn
from typing import Any
from wsgiref.simple_server import WSGIServer, make_server

PRODUCT = "wtx-multi-translator"
ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
CODE_BODY_LENGTH = 25
CODE_LENGTH = 26  # 25 random Crockford Base32 characters plus one check digit.
MAX_BODY_BYTES = 512 * 1024
EXTENSION_ORIGIN = re.compile(r"^chrome-extension://[a-p]{32}$")


def utc_now() -> int:
    return int(time.time())


def database_path() -> Path:
    return Path(os.environ.get("LICENSE_DB_PATH", "./data/licenses.sqlite3")).expanduser()


def pepper() -> bytes:
    value = os.environ.get("LICENSE_PEPPER", "")
    if len(value) < 32:
        raise RuntimeError("LICENSE_PEPPER must contain at least 32 characters")
    return value.encode("utf-8")


def admin_token() -> bytes:
    value = os.environ.get("LICENSE_ADMIN_TOKEN", "")
    if len(value) < 32:
        raise RuntimeError("LICENSE_ADMIN_TOKEN must contain at least 32 characters")
    return value.encode("utf-8")


def normalize_code(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    compact = re.sub(r"[\s-]", "", value).upper().replace("O", "0").replace("I", "1").replace("L", "1")
    if compact.startswith("WTX1"):
        compact = compact[4:]
    if len(compact) != CODE_LENGTH or any(char not in ALPHABET for char in compact):
        return ""
    body, check = compact[:-1], compact[-1]
    checksum = sum((index + 1) * ALPHABET.index(char) for index, char in enumerate(body)) % len(ALPHABET)
    if ALPHABET[checksum] != check:
        return ""
    return "WTX1-" + "-".join((compact[0:5], compact[5:10], compact[10:15], compact[15:20], compact[20:26]))


def keyed_hash(value: str, purpose: str) -> str:
    return hmac.new(pepper(), f"{purpose}:{value}".encode("utf-8"), hashlib.sha256).hexdigest()


def connect() -> sqlite3.Connection:
    path = database_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=15)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA journal_mode = WAL")
    return connection


def initialize() -> None:
    with connect() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS licenses (
                key_hash TEXT PRIMARY KEY,
                product TEXT NOT NULL,
                state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active', 'disabled')),
                max_devices INTEGER NOT NULL DEFAULT 2 CHECK(max_devices BETWEEN 1 AND 2),
                created_at INTEGER NOT NULL,
                order_ref TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS activations (
                key_hash TEXT NOT NULL REFERENCES licenses(key_hash),
                installation_id TEXT NOT NULL,
                token_hash TEXT,
                active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
                activated_at INTEGER NOT NULL,
                last_seen INTEGER NOT NULL,
                PRIMARY KEY(key_hash, installation_id)
            );
            CREATE INDEX IF NOT EXISTS activations_token_idx ON activations(token_hash);
            """
        )


def parse_json(environ: dict[str, Any]) -> dict[str, Any]:
    try:
        length = int(environ.get("CONTENT_LENGTH") or "0")
    except ValueError as error:
        raise ValueError("Invalid content length") from error
    if length < 0 or length > MAX_BODY_BYTES:
        raise ValueError("Request body is too large")
    raw = environ["wsgi.input"].read(length)
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError("Request body must be valid JSON") from error
    if not isinstance(value, dict):
        raise ValueError("Request body must be a JSON object")
    return value


def json_response(start_response, status: str, body: dict[str, Any], origin: str = ""):
    headers = [("Content-Type", "application/json; charset=utf-8"), ("Cache-Control", "no-store")]
    if EXTENSION_ORIGIN.fullmatch(origin):
        headers.extend(
            [
                ("Access-Control-Allow-Origin", origin),
                ("Vary", "Origin"),
                ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
                ("Access-Control-Allow-Headers", "Authorization, Content-Type"),
                ("Access-Control-Max-Age", "600"),
            ]
        )
    payload = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    start_response(status, headers + [("Content-Length", str(len(payload)))])
    return [payload]


def validate_installation(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("Invalid browser installation ID")
    try:
        return str(uuid.UUID(value))
    except (ValueError, AttributeError) as error:
        raise ValueError("Invalid browser installation ID") from error


def slot_counts(db: sqlite3.Connection, key_hash: str) -> tuple[int, int]:
    row = db.execute("SELECT max_devices FROM licenses WHERE key_hash = ?", (key_hash,)).fetchone()
    used = db.execute("SELECT COUNT(*) AS n FROM activations WHERE key_hash = ? AND active = 1", (key_hash,)).fetchone()["n"]
    return int(used), int(row["max_devices"])


def activate(payload: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    if payload.get("product") != PRODUCT:
        return "400 Bad Request", {"ok": False, "error": "This activation code is for a different product."}
    code = normalize_code(payload.get("license_key"))
    installation_id = validate_installation(payload.get("installation_id"))
    if not code:
        return "400 Bad Request", {"ok": False, "error": "Activation code is invalid."}
    key_hash = keyed_hash(code, "license")
    token = secrets.token_urlsafe(32)
    token_hash = keyed_hash(token, "activation-token")
    now = utc_now()
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        license_row = db.execute(
            "SELECT state, max_devices FROM licenses WHERE key_hash = ? AND product = ?",
            (key_hash, PRODUCT),
        ).fetchone()
        if not license_row or license_row["state"] != "active":
            return "403 Forbidden", {"ok": False, "error": "Activation code is unknown or disabled."}
        existing = db.execute(
            "SELECT active FROM activations WHERE key_hash = ? AND installation_id = ?",
            (key_hash, installation_id),
        ).fetchone()
        used = db.execute("SELECT COUNT(*) AS n FROM activations WHERE key_hash = ? AND active = 1", (key_hash,)).fetchone()["n"]
        if existing and not existing["active"] and used >= license_row["max_devices"]:
            return "409 Conflict", {"ok": False, "error": "Both device activations are in use. Deactivate an old device or contact the seller to reset this code."}
        if not existing and used >= license_row["max_devices"]:
            return "409 Conflict", {"ok": False, "error": "Both device activations are in use. Deactivate an old device or contact the seller to reset this code."}
        db.execute(
            """INSERT INTO activations(key_hash, installation_id, token_hash, active, activated_at, last_seen)
               VALUES (?, ?, ?, 1, ?, ?)
               ON CONFLICT(key_hash, installation_id) DO UPDATE SET
                 token_hash = excluded.token_hash, active = 1, last_seen = excluded.last_seen""",
            (key_hash, installation_id, token_hash, now, now),
        )
        used, limit = slot_counts(db, key_hash)
    return "200 OK", {"ok": True, "token": token, "device_slots_used": used, "device_slots_limit": limit}


def validate(payload: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    token = payload.get("token")
    if not isinstance(token, str) or len(token) < 32 or len(token) > 256:
        return "401 Unauthorized", {"ok": False, "valid": False, "error": "This browser is not activated."}
    installation_id = validate_installation(payload.get("installation_id"))
    token_hash = keyed_hash(token, "activation-token")
    now = utc_now()
    with connect() as db:
        row = db.execute(
            """SELECT a.key_hash, l.max_devices FROM activations a
               JOIN licenses l ON l.key_hash = a.key_hash
               WHERE a.installation_id = ? AND a.token_hash = ? AND a.active = 1
                 AND l.state = 'active' AND l.product = ?""",
            (installation_id, token_hash, PRODUCT),
        ).fetchone()
        if not row:
            return "401 Unauthorized", {"ok": False, "valid": False, "error": "License is invalid or has been revoked."}
        db.execute(
            "UPDATE activations SET last_seen = ? WHERE key_hash = ? AND installation_id = ?",
            (now, row["key_hash"], installation_id),
        )
        used, limit = slot_counts(db, row["key_hash"])
    return "200 OK", {"ok": True, "valid": True, "device_slots_used": used, "device_slots_limit": limit}


def deactivate(payload: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    token = payload.get("token")
    if not isinstance(token, str) or len(token) < 32 or len(token) > 256:
        return "401 Unauthorized", {"ok": False, "error": "This browser is not activated."}
    installation_id = validate_installation(payload.get("installation_id"))
    token_hash = keyed_hash(token, "activation-token")
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT key_hash FROM activations WHERE installation_id = ? AND token_hash = ? AND active = 1",
            (installation_id, token_hash),
        ).fetchone()
        if not row:
            return "401 Unauthorized", {"ok": False, "error": "This browser activation is not active."}
        db.execute(
            # Keep the installation bound to its slot. The same browser can
            # activate again, but self-deactivation cannot recycle the code
            # onto an unlimited sequence of new devices.
            "UPDATE activations SET token_hash = NULL WHERE key_hash = ? AND installation_id = ?",
            (row["key_hash"], installation_id),
        )
        used, limit = slot_counts(db, row["key_hash"])
    return "200 OK", {"ok": True, "device_slots_used": used, "device_slots_limit": limit}


def import_codes(payload: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    codes = payload.get("license_keys")
    max_devices = payload.get("max_devices", 2)
    if not isinstance(codes, list) or not codes or len(codes) > 5000:
        return "400 Bad Request", {"ok": False, "error": "license_keys must contain 1 to 5000 activation codes."}
    if not isinstance(max_devices, int) or max_devices not in (1, 2):
        return "400 Bad Request", {"ok": False, "error": "max_devices must be 1 or 2."}
    canonical = [normalize_code(code) for code in codes]
    if any(not code for code in canonical):
        return "400 Bad Request", {"ok": False, "error": "At least one activation code is invalid."}
    hashes = [keyed_hash(code, "license") for code in canonical]
    now = utc_now()
    inserted = 0
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        for key_hash in hashes:
            cursor = db.execute(
                "INSERT OR IGNORE INTO licenses(key_hash, product, state, max_devices, created_at) VALUES (?, ?, 'active', ?, ?)",
                (key_hash, PRODUCT, max_devices, now),
            )
            inserted += cursor.rowcount
    return "200 OK", {"ok": True, "received": len(canonical), "new_codes": inserted, "already_present": len(canonical) - inserted}


def admin_reset(payload: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    code = normalize_code(payload.get("license_key"))
    if not code:
        return "400 Bad Request", {"ok": False, "error": "Activation code is invalid."}
    key_hash = keyed_hash(code, "license")
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        license_row = db.execute("SELECT key_hash FROM licenses WHERE key_hash = ?", (key_hash,)).fetchone()
        if not license_row:
            return "404 Not Found", {"ok": False, "error": "Activation code was not found."}
        cursor = db.execute("UPDATE activations SET active = 0, token_hash = NULL WHERE key_hash = ? AND active = 1", (key_hash,))
    return "200 OK", {"ok": True, "reset_devices": cursor.rowcount}


def admin_disable(payload: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    code = normalize_code(payload.get("license_key"))
    if not code:
        return "400 Bad Request", {"ok": False, "error": "Activation code is invalid."}
    key_hash = keyed_hash(code, "license")
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        cursor = db.execute("UPDATE licenses SET state = 'disabled' WHERE key_hash = ?", (key_hash,))
        if cursor.rowcount:
            db.execute("UPDATE activations SET active = 0, token_hash = NULL WHERE key_hash = ?", (key_hash,))
    if not cursor.rowcount:
        return "404 Not Found", {"ok": False, "error": "Activation code was not found."}
    return "200 OK", {"ok": True}


def authorized(environ: dict[str, Any]) -> bool:
    supplied = environ.get("HTTP_AUTHORIZATION", "")
    expected = "Bearer " + admin_token().decode("utf-8")
    return hmac.compare_digest(supplied, expected)


def application(environ, start_response):
    origin = environ.get("HTTP_ORIGIN", "")
    method = environ.get("REQUEST_METHOD", "GET").upper()
    path = environ.get("PATH_INFO", "")
    if method == "OPTIONS":
        return json_response(start_response, "200 OK", {}, origin)
    if method == "GET" and path == "/health":
        return json_response(start_response, "200 OK", {"ok": True, "service": PRODUCT}, origin)
    if method != "POST":
        return json_response(start_response, "404 Not Found", {"ok": False, "error": "Not found."}, origin)
    try:
        payload = parse_json(environ)
        if path == "/v1/activate":
            status, result = activate(payload)
        elif path == "/v1/validate":
            status, result = validate(payload)
        elif path == "/v1/deactivate":
            status, result = deactivate(payload)
        elif path.startswith("/v1/admin/"):
            if not authorized(environ):
                return json_response(start_response, "401 Unauthorized", {"ok": False, "error": "Unauthorized."}, origin)
            if path == "/v1/admin/import":
                status, result = import_codes(payload)
            elif path == "/v1/admin/reset-license":
                status, result = admin_reset(payload)
            elif path == "/v1/admin/disable-license":
                status, result = admin_disable(payload)
            else:
                status, result = "404 Not Found", {"ok": False, "error": "Not found."}
        else:
            status, result = "404 Not Found", {"ok": False, "error": "Not found."}
        return json_response(start_response, status, result, origin)
    except ValueError as error:
        return json_response(start_response, "400 Bad Request", {"ok": False, "error": str(error)}, origin)
    except RuntimeError:
        return json_response(start_response, "503 Service Unavailable", {"ok": False, "error": "License service is not configured."}, origin)
    except Exception:
        # Intentionally do not log request bodies, activation codes, or tokens.
        return json_response(start_response, "500 Internal Server Error", {"ok": False, "error": "License service error."}, origin)


initialize()

if __name__ == "__main__":
    host = os.environ.get("LICENSE_BIND_HOST", "127.0.0.1")
    port = int(os.environ.get("LICENSE_BIND_PORT", "8787"))

    class ThreadingWSGIServer(ThreadingMixIn, WSGIServer):
        daemon_threads = True

    with make_server(host, port, application, server_class=ThreadingWSGIServer) as server:
        print(f"Development server listening on http://{host}:{port}; put production behind HTTPS.")
        server.serve_forever()
