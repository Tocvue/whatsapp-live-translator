#!/usr/bin/python3
import getpass
import json
import pathlib
import subprocess
import sys

HOST_NAME = "com.tocvue.whatsapp_translator"
KEYCHAIN_SERVICE = "com.tocvue.whatsapp-live-translator.deepseek"
LEGACY_KEYCHAIN_SERVICE = "com.tocvue.whatsapp-live-translator.deepl"
EXTENSION_DIR = pathlib.Path(__file__).resolve().parent
APP_SUPPORT_DIR = pathlib.Path.home() / "Library/Application Support/Tocvue/WhatsAppLiveTranslator"
HOST_PATH = APP_SUPPORT_DIR / "host.py"
CONFIG_PATH = APP_SUPPORT_DIR / "host-config.json"
LEGACY_HOST_PATH = EXTENSION_DIR / "host.py"
LEGACY_CONFIG_PATH = EXTENSION_DIR / "host-config.json"
MANIFEST_PATH = pathlib.Path.home() / "Library/Application Support/Google/Chrome/NativeMessagingHosts" / f"{HOST_NAME}.json"


def main():
    if sys.platform != "darwin":
        print("此卸载助手当前适用于 macOS 版 Google Chrome。")
        return 1
    if MANIFEST_PATH.exists():
        try:
            manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            manifest = {}
        registered_path = manifest.get("path")
        if manifest.get("name") == HOST_NAME and registered_path in {str(HOST_PATH), str(LEGACY_HOST_PATH)}:
            MANIFEST_PATH.unlink()
            print("已移除 Chrome 的本机翻译助手注册。")
    CONFIG_PATH.unlink(missing_ok=True)
    HOST_PATH.unlink(missing_ok=True)
    try:
        APP_SUPPORT_DIR.rmdir()
    except OSError:
        pass
    LEGACY_CONFIG_PATH.unlink(missing_ok=True)
    answer = input("同时从 macOS 钥匙串删除本扩展保存的 DeepSeek 密钥和旧版遗留密钥？输入 DELETE 确认：").strip()
    if answer == "DELETE":
        for service, label in ((KEYCHAIN_SERVICE, "DeepSeek"), (LEGACY_KEYCHAIN_SERVICE, "旧版")):
            result = subprocess.run([
                "/usr/bin/security", "delete-generic-password",
                "-a", getpass.getuser(), "-s", service,
            ], capture_output=True, text=True)
            print(f"已处理{label}钥匙串项目。" if result.returncode == 0 else f"没有找到{label}钥匙串项目。")
    else:
        print("钥匙串密钥保留。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
