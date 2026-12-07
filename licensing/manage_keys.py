#!/usr/bin/env python3
"""Generate private activation-code inventories and import them to the server."""

from __future__ import annotations

import argparse
import csv
import json
import os
import secrets
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
PRODUCT = "wtx-multi-translator"
DEFAULT_INVENTORY = Path(__file__).resolve().parent / "private" / "activation-codes-batch-20260925.csv"


def make_code() -> str:
    body = "".join(secrets.choice(ALPHABET) for _ in range(25))
    checksum = sum((index + 1) * ALPHABET.index(char) for index, char in enumerate(body)) % len(ALPHABET)
    compact = body + ALPHABET[checksum]
    return "WTX1-" + "-".join((compact[0:5], compact[5:10], compact[10:15], compact[15:20], compact[20:26]))


def generate(path: Path, count: int) -> None:
    if not 1 <= count <= 10000:
        raise ValueError("count must be between 1 and 10000")
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError as error:
        raise FileExistsError(f"Refusing to overwrite existing inventory: {path}") from error
    codes: set[str] = set()
    while len(codes) < count:
        codes.add(make_code())
    with os.fdopen(descriptor, "w", encoding="utf-8-sig", newline="") as target:
        writer = csv.DictWriter(target, fieldnames=["serial", "activation_code", "device_limit", "status", "order_ref", "buyer_note"])
        writer.writeheader()
        for serial, code in enumerate(sorted(codes), 1):
            writer.writerow({
                "serial": f"WTX-1-{serial:04d}",
                "activation_code": code,
                "device_limit": 2,
                "status": "unused",
                "order_ref": "",
                "buyer_note": "",
            })
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def post_json(url: str, payload: dict, token: str) -> dict:
    request = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            result = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"License service returned HTTP {error.code}") from error
    except (urllib.error.URLError, TimeoutError) as error:
        raise RuntimeError("Could not connect to the license service") from error
    if not isinstance(result, dict) or not result.get("ok"):
        raise RuntimeError("License service rejected the request")
    return result


def import_inventory(path: Path, base_url: str) -> dict:
    token = os.environ.get("LICENSE_ADMIN_TOKEN", "")
    if len(token) < 32:
        raise RuntimeError("Set LICENSE_ADMIN_TOKEN in the environment before importing")
    with path.open("r", encoding="utf-8-sig", newline="") as source:
        rows = list(csv.DictReader(source))
    codes = [row.get("activation_code", "") for row in rows]
    if not codes or any(not code for code in codes):
        raise ValueError("Inventory has no activation codes or contains an empty code")
    return post_json(base_url.rstrip("/") + "/v1/admin/import", {"license_keys": codes, "max_devices": 2}, token)


def reset_license(code: str, base_url: str) -> dict:
    token = os.environ.get("LICENSE_ADMIN_TOKEN", "")
    if len(token) < 32:
        raise RuntimeError("Set LICENSE_ADMIN_TOKEN in the environment before resetting a code")
    return post_json(base_url.rstrip("/") + "/v1/admin/reset-license", {"license_key": code}, token)


def assign_code(path: Path, order_ref: str, output: Path) -> None:
    order_ref = order_ref.strip()
    if not order_ref or len(order_ref) > 128 or any(char in order_ref for char in "\r\n\0"):
        raise ValueError("order reference must contain 1 to 128 characters")
    with path.open("r", encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source)
        fieldnames = reader.fieldnames
        rows = list(reader)
    if not fieldnames or "activation_code" not in fieldnames or "status" not in fieldnames:
        raise ValueError("Inventory file is missing required columns")

    existing = next((row for row in rows if row.get("order_ref", "") == order_ref and row.get("status") == "assigned"), None)
    selected = existing or next((row for row in rows if row.get("status") == "unused"), None)
    if selected is None:
        raise ValueError("No unused activation codes remain")
    code = selected["activation_code"]

    output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if output.exists():
        try:
            existing_output = output.read_text(encoding="utf-8").strip()
        except OSError as error:
            raise ValueError("Could not read existing assignment file") from error
        if existing_output != code:
            raise FileExistsError(f"Refusing to overwrite a different assignment file: {output}")

    if not existing:
        selected["status"] = "assigned"
        selected["order_ref"] = order_ref
        descriptor, temporary_name = tempfile.mkstemp(prefix=".codes-", suffix=".csv", dir=path.parent)
        try:
            os.fchmod(descriptor, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8-sig", newline="") as target:
                writer = csv.DictWriter(target, fieldnames=fieldnames)
                writer.writeheader()
                writer.writerows(rows)
            os.replace(temporary_name, path)
            os.chmod(path, 0o600)
        except Exception:
            try:
                os.unlink(temporary_name)
            except OSError:
                pass
            raise

    if not output.exists():
        descriptor = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as target:
            target.write(code + "\n")
    print(f"One activation code assigned for order {order_ref}; private delivery file: {output}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Manage WhatsApp translator activation codes.")
    commands = parser.add_subparsers(dest="command", required=True)
    generate_command = commands.add_parser("generate", help="Generate a private CSV inventory")
    generate_command.add_argument("--count", type=int, default=1000)
    generate_command.add_argument("--output", type=Path, default=DEFAULT_INVENTORY)
    import_command = commands.add_parser("import", help="Import code hashes into the deployed service")
    import_command.add_argument("--inventory", type=Path, default=DEFAULT_INVENTORY)
    import_command.add_argument("--server", default=os.environ.get("LICENSE_SERVER_URL", ""))
    reset_command = commands.add_parser("reset", help="Free both device slots for a code")
    reset_command.add_argument("activation_code")
    reset_command.add_argument("--server", default=os.environ.get("LICENSE_SERVER_URL", ""))
    assign_command = commands.add_parser("assign", help="Reserve one code for an order in the private inventory")
    assign_command.add_argument("--order-ref", required=True)
    assign_command.add_argument("--inventory", type=Path, default=DEFAULT_INVENTORY)
    assign_command.add_argument("--output", type=Path, required=True, help="Private text file to receive the assigned code")
    args = parser.parse_args()

    try:
        if args.command == "generate":
            generate(args.output, args.count)
            print(f"Generated {args.count} activation codes in private inventory: {args.output}")
        elif args.command == "import":
            if not args.server:
                raise ValueError("Set LICENSE_SERVER_URL or pass --server after deploying the service")
            result = import_inventory(args.inventory, args.server)
            print(f"Imported {result.get('new_codes', 0)} new codes; {result.get('already_present', 0)} were already loaded.")
        elif args.command == "reset":
            if not args.server:
                raise ValueError("Set LICENSE_SERVER_URL or pass --server after deploying the service")
            result = reset_license(args.activation_code, args.server)
            print(f"Reset complete. Freed {result.get('reset_devices', 0)} device slot(s).")
        elif args.command == "assign":
            assign_code(args.inventory, args.order_ref, args.output)
        return 0
    except (OSError, RuntimeError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
