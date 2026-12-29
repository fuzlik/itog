"""Install the optional local speech recognizer. Never invoked on app startup."""
from hashlib import file_digest
import json
from pathlib import Path
from shutil import which
from subprocess import CalledProcessError, check_output, run
from sys import executable
from tempfile import TemporaryDirectory

PROJECT = Path(__file__).resolve().parents[1]
ROOT = PROJECT / "local-data" / "audio"
VENV = ROOT / "venv"
PYTHON = VENV / "bin" / "python"
PACKAGES = ["numpy==2.4.6", "sherpa-onnx==2.0.3", "sherpa-onnx-core==2.0.3"]

# The ONNX export and vocabulary must come from the same revision.
GIGAAM = "https://huggingface.co/ai-babai/gigaam-v4-onnx/resolve/d39e2a200f596315acef7003d246b65a73e9a327/ctc-e2e"
SILERO = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models"
VOCABULARY_SHA256 = "c6a37fab667d53c37e66835c90083808daa116c3993c5e93ce518b5a3896de6e"
FILES = [
    (GIGAAM, "model.int8.onnx", "0f61ec8ca69517cb68e24531c5000053b80ab84cf7071cc294571edfae493462"),
    (GIGAAM, "tokens.txt", VOCABULARY_SHA256),
    (SILERO, "silero_vad.onnx", "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6"),
]


def sha256(path):
    with path.open("rb") as f:
        return file_digest(f, "sha256").hexdigest()


def install_file(base, name, expected):
    dest = ROOT / name
    if dest.is_file() and sha256(dest) == expected:
        print(f"{name} уже проверен.")
        return
    print(f"Загружаю {name}…", flush=True)
    with TemporaryDirectory(dir=ROOT) as temp:
        part = Path(temp) / name
        run(["curl", "--fail", "--location", "--proto", "=https", "--retry", "3",
             "--connect-timeout", "20", "--progress-bar", "--output", part, f"{base}/{name}"], check=True)
        if sha256(part) != expected:
            raise SystemExit(f"Не совпала сумма SHA-256 для {name}. Файл не установлен.")
        part.replace(dest)


def main():
    for tool in ("uv", "curl", "ffmpeg", "ffprobe"):
        if not which(tool):
            raise SystemExit(f"Установите {tool} и повторите npm run setup:audio.")
    for tool in ("ffmpeg", "ffprobe"):
        protocols = check_output([tool, "-v", "error", "-protocols"], text=True)
        if "fd" not in protocols.partition("Output:")[0].split():
            raise SystemExit(f"Обновите {tool} до сборки с поддержкой входного протокола fd.")

    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not PYTHON.is_file():
        run(["uv", "venv", "--python", executable, "--no-python-downloads", VENV], check=True)
    run(["uv", "pip", "install", "--python", PYTHON, "--only-binary=:all:", *PACKAGES], check=True)
    for artifact in FILES:
        install_file(*artifact)
    check = check_output([PYTHON, "-I", PROJECT / "server/transcribe.py", "--check"], text=True)
    if not json.loads(check).get("available"):
        raise SystemExit("Не удалось запустить распознавание. Проверьте FFmpeg и окружение Python.")
    print("GigaAM и Silero VAD готовы. Запустите «Итог» командой npm run dev.")


if __name__ == "__main__":
    try:
        main()
    except (CalledProcessError, OSError) as exc:
        raise SystemExit(f"Установка не завершена. {exc}\nПовторите npm run setup:audio.") from None
