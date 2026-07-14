import os
import shutil
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MODEL_ROOT = ROOT / "models"
HF = "https://huggingface.co/{repo}/resolve/main/{path}?download=true"

FILES = {
    "quality": (
        "d0gr/sdxl-lightning-onnx-webgpu",
        (
            "text_encoder/model.onnx",
            "text_encoder/model.onnx_data",
            "text_encoder_2/model.onnx",
            "text_encoder_2/model.onnx_data",
            "tokenizer/tokenizer.json",
            "tokenizer/tokenizer_config.json",
            "tokenizer_2/tokenizer.json",
            "tokenizer_2/tokenizer_config.json",
            "unet/model.onnx",
            "unet/model.onnx_data",
            "unet/model.onnx_data_1",
            "unet/model.onnx_data_2",
            "vae_decoder/model.onnx",
            "vae_decoder/model.onnx_data",
        ),
    ),
    "light": (
        "d0gr/sdxl-lightning-onnx-webgpu-int4",
        ("unet/model_q4.onnx", "unet/model_q4.onnx_data"),
    ),
}


def is_complete_model_file(path: Path) -> bool:
    if not path.is_file() or path.stat().st_size == 0:
        return False
    with path.open("rb") as source:
        return not source.read(128).startswith(b"version https://git-lfs.github.com/spec/v1")


def download(repo: str, relative: str, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_suffix(destination.suffix + ".part")
    existing = partial.stat().st_size if partial.exists() else 0
    headers = {"User-Agent": "WebImage-local-model-downloader/1.0"}
    if existing:
        headers["Range"] = f"bytes={existing}-"
    url = HF.format(repo=repo, path=relative)
    request = urllib.request.Request(url, headers=headers)

    with urllib.request.urlopen(request, timeout=90) as response:
        resumed = existing > 0 and response.status == 206
        mode = "ab" if resumed else "wb"
        if not resumed:
            existing = 0
        remaining = int(response.headers.get("Content-Length", "0"))
        total = existing + remaining
        copied = existing
        last_report = time.monotonic()
        with partial.open(mode) as output:
            while True:
                block = response.read(8 * 1024 * 1024)
                if not block:
                    break
                output.write(block)
                copied += len(block)
                now = time.monotonic()
                if now - last_report >= 2:
                    pct = copied * 100 / total if total else 0
                    print(f"  {copied / 2**30:.2f}/{total / 2**30:.2f} GiB ({pct:.1f}%)", flush=True)
                    last_report = now
    os.replace(partial, destination)


def main() -> int:
    for folder, (repo, paths) in FILES.items():
        for relative in paths:
            destination = MODEL_ROOT / folder / relative
            if is_complete_model_file(destination):
                print(f"[skip] {folder}/{relative}", flush=True)
                continue
            if destination.exists():
                destination.unlink()
            print(f"[download] {repo}/{relative}", flush=True)
            for attempt in range(1, 6):
                try:
                    download(repo, relative, destination)
                    break
                except (OSError, urllib.error.URLError) as error:
                    if attempt == 5:
                        raise
                    print(f"  attempt {attempt} failed: {error}; resuming", flush=True)
                    time.sleep(min(attempt * 2, 8))
    print("All local WebGPU models downloaded.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
