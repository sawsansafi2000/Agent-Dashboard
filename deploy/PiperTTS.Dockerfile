FROM python:3.12-slim

RUN pip install --no-cache-dir piper-tts==1.9.3 \
    && mkdir -p /app /voices

RUN python - <<'PY'
import urllib.request
base = "https://huggingface.co/Thorsten-Voice/Piper-Thorsten-CC0/resolve/main/onnx/"
urllib.request.urlretrieve(base + "de_DE-thorsten_cc0-medium.onnx", "/voices/model.onnx")
urllib.request.urlretrieve(base + "de_DE-thorsten_cc0-medium.onnx.json", "/voices/model.onnx.json")
PY

COPY scripts/piper_tts_server.py /app/piper_tts_server.py
USER 1000:1000
EXPOSE 5100
ENTRYPOINT ["python", "/app/piper_tts_server.py"]
