#!/bin/bash
# Запустить расшифровку записей руками (обычно не нужно: serve.py запускает воркер сам, пока открыт ULTIMATE).
cd "$(dirname "$0")"
[ -x .venv/bin/python ] || { echo "Сначала запустите voice/setup.command"; read -r -p "Enter…"; exit 1; }
exec .venv/bin/python worker.py
