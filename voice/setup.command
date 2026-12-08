#!/bin/bash
# Окружение для расшифровки записей на этом Mac (один раз, нужен интернет): Python 3.12 + mlx-whisper + модель Whisper.
cd "$(dirname "$0")"
if ! command -v uv >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/uv" ]; then
  echo "Ставлю uv (менеджер Python)…"; curl -LsSf https://astral.sh/uv/install.sh | sh || { echo "Не удалось поставить uv"; read -r -p "Enter…"; exit 1; }
fi
UV="$(command -v uv || echo "$HOME/.local/bin/uv")"
"$UV" python install 3.12 >/dev/null 2>&1
"$UV" venv .venv --python 3.12 || { read -r -p "Enter…"; exit 1; }
"$UV" pip install --python .venv/bin/python mlx-whisper numpy requests cryptography imageio-ffmpeg || { read -r -p "Enter…"; exit 1; }
echo "Скачиваю модель распознавания (≈1,6 ГБ)…"
.venv/bin/python -c "from huggingface_hub import snapshot_download; snapshot_download('mlx-community/whisper-large-v3-turbo'); print('Модель на месте')"
echo "Готово. Откройте ULTIMATE (start.command) → Настройки → «Расшифровка на этом Mac» → «Передать ключ»."
read -r -p "Нажмите Enter…"
