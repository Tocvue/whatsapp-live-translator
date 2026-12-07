#!/usr/bin/python3
import json
import os
import pathlib
import re
import shutil
import sys

HOST_NAME = "com.tocvue.whatsapp_translator"
EXTENSION_DIR = pathlib.Path(__file__).resolve().parent
SOURCE_HOST_PATH = EXTENSION_DIR / "host.py"
APP_SUPPORT_DIR = pathlib.Path.home() / "Library/Application Support/Tocvue/WhatsAppLiveTranslator"
HOST_PATH = APP_SUPPORT_DIR / "host.py"
CONFIG_PATH = APP_SUPPORT_DIR / "host-config.json"
LEGACY_CONFIG_PATH = EXTENSION_DIR / "host-config.json"
MANIFEST_DIR = pathlib.Path.home() / "Library/Application Support/Google/Chrome/NativeMessagingHosts"
MANIFEST_PATH = MANIFEST_DIR / f"{HOST_NAME}.json"


def main():
    if sys.platform != "darwin":
        print("此安装助手当前适用于 macOS 版 Google Chrome。")
        return 1

    print("WhatsApp 多语言翻译 · DeepSeek 翻译 Agent 配置")
    print("先在 chrome://extensions 中复制本扩展的 32 位 ID。")
    extension_id = input("扩展 ID：").strip()
    if not re.fullmatch(r"[a-p]{32}", extension_id):
        print("扩展 ID 格式无效；应为 32 个 a–p 字母。")
        return 1

    APP_SUPPORT_DIR.mkdir(parents=True, exist_ok=True)
    temporary_host = HOST_PATH.with_suffix(".py.tmp")
    shutil.copy2(SOURCE_HOST_PATH, temporary_host)
    os.chmod(temporary_host, 0o755)
    temporary_host.replace(HOST_PATH)

    temporary_config = CONFIG_PATH.with_suffix(".json.tmp")
    temporary_config.write_text(json.dumps({"extension_id": extension_id}), encoding="utf-8")
    os.chmod(temporary_config, 0o600)
    temporary_config.replace(CONFIG_PATH)
    LEGACY_CONFIG_PATH.unlink(missing_ok=True)

    host_manifest = {
        "name": HOST_NAME,
        "description": "WhatsApp 多语言翻译的 DeepSeek 安全桥接",
        "path": str(HOST_PATH),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{extension_id}/"],
    }
    MANIFEST_DIR.mkdir(parents=True, exist_ok=True)
    temporary = MANIFEST_PATH.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(host_manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(MANIFEST_PATH)
    print("本机翻译助手已注册。回到 chrome://extensions 重新加载本扩展，再到设置输入 DeepSeek API Key、测试连接并保存。")
    print(f"本机助手安装位置：{HOST_PATH}")
    print(f"Chrome 助手清单：{MANIFEST_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
