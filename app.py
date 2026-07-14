import os
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request, send_from_directory, url_for


ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

MODEL_DIR = (ROOT / os.getenv("MODEL_DIR", "models")).resolve()

app = Flask(__name__)

QUALITY_REQUIRED = (
    "tokenizer/tokenizer.json",
    "tokenizer/tokenizer_config.json",
    "tokenizer_2/tokenizer.json",
    "tokenizer_2/tokenizer_config.json",
    "text_encoder/model.onnx",
    "text_encoder/model.onnx_data",
    "text_encoder_2/model.onnx",
    "text_encoder_2/model.onnx_data",
    "unet/model.onnx",
    "unet/model.onnx_data",
    "unet/model.onnx_data_1",
    "unet/model.onnx_data_2",
    "vae_decoder/model.onnx",
    "vae_decoder/model.onnx_data",
)

LIGHT_REQUIRED = (
    "unet/model_q4.onnx",
    "unet/model_q4.onnx_data",
)


def files_ready(folder: str, required: tuple[str, ...]) -> bool:
    base = MODEL_DIR / folder
    return all((base / name).is_file() and (base / name).stat().st_size > 0 for name in required)


@app.after_request
def set_headers(response):
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    response.headers["Cross-Origin-Embedder-Policy"] = "require-corp"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    return response


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/config")
def config():
    quality_root = url_for("model_file", filename="quality", _external=True)
    light_root = url_for("model_file", filename="light", _external=True)
    return jsonify(
        gpu_only=True,
        models=[
            {
                "id": "sdxl-lightning-4step",
                "name": "SDXL Lightning Quality",
                "description": "Local fp16 SDXL Lightning, 256–1024 square",
                "ready": files_ready("quality", QUALITY_REQUIRED),
                "repo": quality_root,
                "encoder_repo": quality_root,
                "unet_file": "model",
                "steps": 6,
                "guidance": 1.5,
                "precision": "fp16",
                "disk_size_gb": 6.9,
                "recommended_vram_gb": 8,
                "chrome_only": False,
            },
            {
                "id": "sdxl-lightning-q4",
                "name": "SDXL Lightning Light",
                "description": "Local int4 SDXL Lightning, 256–1024 square",
                "ready": files_ready("quality", QUALITY_REQUIRED) and files_ready("light", LIGHT_REQUIRED),
                "repo": light_root,
                "encoder_repo": quality_root,
                "unet_file": "model_q4",
                "steps": 4,
                "guidance": 0,
                "precision": "int4",
                "disk_size_gb": 3.6,
                "recommended_vram_gb": 6,
                "chrome_only": True,
            },
        ],
    )


@app.get("/api/health")
def health():
    return jsonify(ok=True, model_dir=str(MODEL_DIR))


@app.get("/models/<path:filename>")
def model_file(filename: str):
    response = send_from_directory(MODEL_DIR, filename, conditional=True)
    response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return response


if __name__ == "__main__":
    app.run(
        host=os.getenv("FLASK_HOST", "127.0.0.1"),
        port=int(os.getenv("FLASK_PORT", "5000")),
        debug=os.getenv("FLASK_DEBUG", "0") == "1",
        threaded=True,
    )
