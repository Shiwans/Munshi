# Long-lived voice worker for servers without Apple Silicon: faster-whisper (CTranslate2, int8 on CPU).
# The model loads once; Node sends one JSON line per voice note and reads one JSON line back.
#   stdin:  {"wav": "/tmp/…/voice.wav", "language": null}
#   stdout: {"text": "Sagar ne 1500 diye"}  or  {"error": "…"}
import json, os, sys
from faster_whisper import WhisperModel

model = WhisperModel(
    os.environ.get("WHISPER_MODEL", "large-v3-turbo"),
    device="cpu",
    compute_type=os.environ.get("WHISPER_COMPUTE", "int8"),
    cpu_threads=int(os.environ.get("WHISPER_THREADS", "0")),
)
PROMPT = "Sagar ne 1500 diye. Gupta 3 jalli 72 kilo 28 rate udhaar. Aaj ka hisaab."
print(json.dumps({"ready": True}), flush=True)

for line in sys.stdin:
    try:
        req = json.loads(line)
        segments, _ = model.transcribe(
            req["wav"], language=req.get("language") or None, initial_prompt=PROMPT, beam_size=1, vad_filter=True
        )
        print(json.dumps({"text": " ".join(s.text.strip() for s in segments).strip()}), flush=True)
    except Exception as e:  # one bad file never kills the worker
        print(json.dumps({"error": str(e)[:200]}), flush=True)
