import hashlib
import hmac
import json
import os
import subprocess
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


TOKEN = os.environ.get("PIPER_TTS_TOKEN", "")
MODEL = os.environ.get("PIPER_MODEL", "/voices/model.onnx")
CONFIG = os.environ.get("PIPER_MODEL_CONFIG", "/voices/model.onnx.json")
MAX_TEXT_BYTES = 16_000


class Handler(BaseHTTPRequestHandler):
    server_version = "NaturVitale-Piper/1"

    def log_message(self, _format, *_args):
        pass

    def send_json(self, status, value):
        data = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def authorized(self):
        expected = f"Bearer {TOKEN}".encode()
        supplied = self.headers.get("Authorization", "").encode()
        return bool(TOKEN) and hmac.compare_digest(supplied, expected)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"status": "ok", "model": "Thorsten-CC0"})
            return
        self.send_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/synthesize":
            self.send_json(404, {"error": "not found"})
            return
        if not self.authorized():
            self.send_json(401, {"error": "unauthorized"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 10 or length > MAX_TEXT_BYTES:
                self.send_json(413, {"error": "invalid request size"})
                return
            payload = json.loads(self.rfile.read(length))
            text = str(payload.get("text", "")).strip()
            if len(text) < 2 or len(text) > 4_000:
                self.send_json(400, {"error": "invalid text"})
                return
            if not text or any(ord(char) < 9 for char in text):
                self.send_json(400, {"error": "invalid text"})
                return
            with tempfile.TemporaryDirectory() as directory:
                output_path = os.path.join(directory, "speech.wav")
                completed = subprocess.run(
                    [
                        "python", "-m", "piper",
                        "-m", MODEL,
                        "-c", CONFIG,
                        "-f", output_path,
                    ],
                    input=text.encode("utf-8"),
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    timeout=120,
                )
                if completed.returncode != 0:
                    self.send_json(502, {"error": completed.stderr.decode("utf-8", "replace")[-500:]})
                    return
                with open(output_path, "rb") as stream:
                    audio = stream.read()
            if len(audio) < 256 or len(audio) > 20 * 1024 * 1024:
                self.send_json(502, {"error": "invalid audio output"})
                return
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(audio)))
            self.send_header("X-Content-SHA256", hashlib.sha256(audio).hexdigest())
            self.end_headers()
            self.wfile.write(audio)
        except (ValueError, json.JSONDecodeError):
            self.send_json(400, {"error": "invalid JSON"})
        except subprocess.TimeoutExpired:
            self.send_json(504, {"error": "speech generation timed out"})
        except Exception:
            self.send_json(500, {"error": "speech generation failed"})


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 5100), Handler).serve_forever()
