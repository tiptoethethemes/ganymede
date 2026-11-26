#!/usr/bin/env python3
"""Find where the streamer starts talking in archived videos.

Scans the videos directory for finished archives and, for each one without a
result yet, decodes the opening audio with ffmpeg and runs Silero VAD (an
ONNX voice-activity model) over it. The first stretch of sustained speech is
written next to the video as ``<video stem>.intro.json``:

    {"version": 1, "speech_start": 412.3, "analyzed_seconds": 480.0}

``speech_start`` is null when no speech was found in the scanned window. The
web player reads this file to drive its "Skip intro" button.

Usage:
    intro-detector.py --watch                 # loop forever (supervisord)
    intro-detector.py --once                  # one pass over the library
    intro-detector.py --file path/to/video.mp4 [--force]
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from collections import deque
from pathlib import Path

import numpy as np
import onnxruntime

RESULT_VERSION = 1
SAMPLE_RATE = 16000
FRAME = 512                      # 32 ms per VAD frame at 16 kHz
CONTEXT = 64                     # Silero v5+ prepends 64 samples of context
FRAME_SECONDS = FRAME / SAMPLE_RATE

SPEECH_PROB = 0.6                # frame counts as speech above this
WINDOW_SECONDS = 20.0            # sustained-speech window
WINDOW_SPEECH_FRACTION = 0.35    # share of the window that must be speech
MIN_RUN_SECONDS = 0.25           # shortest run that can start the window
LEAD_IN_SECONDS = 1.0            # start the skip slightly before speech
SETTLE_SECONDS = 15 * 60         # skip files modified more recently (still writing)

DEFAULT_MODEL = Path(__file__).with_name("silero_vad.onnx")


def log(msg: str) -> None:
    print(f"[intro-detector] {msg}", flush=True)


class SileroVad:
    def __init__(self, model_path: Path):
        opts = onnxruntime.SessionOptions()
        opts.inter_op_num_threads = 1
        opts.intra_op_num_threads = 1
        self.session = onnxruntime.InferenceSession(
            str(model_path), sess_options=opts, providers=["CPUExecutionProvider"]
        )
        self.sr = np.array(SAMPLE_RATE, dtype=np.int64)
        self.reset()

    def reset(self) -> None:
        self.state = np.zeros((2, 1, 128), dtype=np.float32)
        self.context = np.zeros((1, CONTEXT), dtype=np.float32)

    def __call__(self, frame: np.ndarray) -> float:
        x = np.concatenate([self.context, frame.reshape(1, FRAME)], axis=1)
        out, self.state = self.session.run(
            None, {"input": x, "state": self.state, "sr": self.sr}
        )
        self.context = x[:, -CONTEXT:]
        return float(out[0][0])


def find_speech_start(media: Path, vad: SileroVad, max_seconds: float) -> tuple[float | None, float]:
    """Return (speech_start_seconds_or_None, seconds_analyzed)."""
    cmd = [
        "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
        "-t", str(max_seconds), "-i", str(media),
        "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "s16le", "-",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    vad.reset()

    window_frames = int(WINDOW_SECONDS / FRAME_SECONDS)
    needed = int(window_frames * WINDOW_SPEECH_FRACTION)
    min_run = max(1, int(MIN_RUN_SECONDS / FRAME_SECONDS))

    window: deque[bool] = deque(maxlen=window_frames)
    speech_in_window = 0
    run_starts: deque[int] = deque()   # frame indexes where qualifying runs start
    run_len = 0
    frame_index = 0
    result: float | None = None
    bytes_per_frame = FRAME * 2
    buf = b""

    try:
        assert proc.stdout is not None
        while True:
            chunk = proc.stdout.read(bytes_per_frame * 256)
            if not chunk:
                break
            buf += chunk
            usable = len(buf) - (len(buf) % bytes_per_frame)
            samples = np.frombuffer(buf[:usable], dtype=np.int16).astype(np.float32) / 32768.0
            buf = buf[usable:]

            for frame in samples.reshape(-1, FRAME):
                is_speech = vad(frame) >= SPEECH_PROB

                if len(window) == window.maxlen and window[0]:
                    speech_in_window -= 1
                window.append(is_speech)
                speech_in_window += is_speech

                if is_speech:
                    run_len += 1
                    if run_len == min_run:
                        run_starts.append(frame_index - min_run + 1)
                else:
                    run_len = 0

                # Forget runs that have slid out of the window.
                while run_starts and run_starts[0] <= frame_index - window_frames:
                    run_starts.popleft()

                if speech_in_window >= needed and run_starts:
                    result = max(0.0, run_starts[0] * FRAME_SECONDS - LEAD_IN_SECONDS)
                    break

                frame_index += 1

            if result is not None:
                break
    finally:
        proc.kill()
        proc.wait()

    analyzed = frame_index * FRAME_SECONDS
    if result is None and proc.returncode not in (0, -9) and analyzed == 0:
        err = proc.stderr.read().decode(errors="replace").strip() if proc.stderr else ""
        raise RuntimeError(f"ffmpeg could not decode audio: {err[:300]}")
    return (round(result, 1) if result is not None else None), round(analyzed, 1)


def result_path(media: Path) -> Path:
    return media.with_suffix(".intro.json")


def write_result(media: Path, speech_start: float | None, analyzed: float) -> None:
    out = result_path(media)
    tmp = out.with_suffix(".tmp")
    tmp.write_text(json.dumps({
        "version": RESULT_VERSION,
        "speech_start": speech_start,
        "analyzed_seconds": analyzed,
        "detected_at": int(time.time()),
    }))
    os.replace(tmp, out)


def find_videos(root: Path):
    for dirpath, dirnames, filenames in os.walk(root):
        # Ganymede's temp/in-progress HLS lives outside the videos dir, but be safe.
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        in_hls_dir = dirpath.endswith("-video_hls")
        for name in filenames:
            if name.endswith("-video.mp4") or (in_hls_dir and name.endswith(".m3u8")):
                yield Path(dirpath) / name


def needs_analysis(media: Path) -> bool:
    out = result_path(media)
    if out.exists():
        try:
            if json.loads(out.read_text()).get("version") == RESULT_VERSION:
                return False
        except (OSError, ValueError):
            pass
    try:
        return time.time() - media.stat().st_mtime > SETTLE_SECONDS
    except OSError:
        return False


def analyze(media: Path, vad: SileroVad, max_seconds: float) -> None:
    started = time.time()
    speech_start, analyzed = find_speech_start(media, vad, max_seconds)
    write_result(media, speech_start, analyzed)
    found = f"speech at {speech_start:.1f}s" if speech_start is not None else "no speech found"
    log(f"{media}: {found} (scanned {analyzed:.0f}s in {time.time() - started:.0f}s)")


def scan_once(root: Path, vad: SileroVad, max_seconds: float) -> int:
    pending = [m for m in find_videos(root) if needs_analysis(m)]
    # Newest archives first: those are the ones about to be watched.
    pending.sort(key=lambda m: m.stat().st_mtime, reverse=True)
    for media in pending:
        try:
            analyze(media, vad, max_seconds)
        except Exception as exc:  # keep going; one bad file shouldn't stop the loop
            log(f"{media}: failed: {exc}")
    return len(pending)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--videos-dir", default=os.environ.get("VIDEOS_DIR", "/data/videos"))
    parser.add_argument("--model", default=os.environ.get("INTRO_DETECTOR_MODEL", str(DEFAULT_MODEL)))
    parser.add_argument("--max-minutes", type=float, default=float(os.environ.get("INTRO_DETECTOR_MAX_MINUTES", "45")))
    parser.add_argument("--interval", type=int, default=int(os.environ.get("INTRO_DETECTOR_INTERVAL", "600")))
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--watch", action="store_true")
    mode.add_argument("--once", action="store_true")
    mode.add_argument("--file")
    parser.add_argument("--force", action="store_true", help="re-analyze even if a result exists")
    parser.add_argument("--print", action="store_true", help="with --file: print the result instead of writing it")
    args = parser.parse_args()

    if os.environ.get("INTRO_DETECTOR_ENABLED", "true").lower() in ("0", "false", "no"):
        log("disabled by INTRO_DETECTOR_ENABLED")
        while args.watch:
            time.sleep(86400)
        return 0

    vad = SileroVad(Path(args.model))
    max_seconds = args.max_minutes * 60

    if args.file:
        media = Path(args.file)
        if args.print:
            speech_start, analyzed = find_speech_start(media, vad, max_seconds)
            print(json.dumps({"speech_start": speech_start, "analyzed_seconds": analyzed}))
        elif args.force or needs_analysis(media) or not result_path(media).exists():
            analyze(media, vad, max_seconds)
        return 0

    root = Path(args.videos_dir)
    if args.once:
        scan_once(root, vad, max_seconds)
        return 0

    log(f"watching {root} every {args.interval}s (first {args.max_minutes:g} min of each video)")
    while True:
        try:
            scan_once(root, vad, max_seconds)
        except Exception as exc:
            log(f"scan failed: {exc}")
        time.sleep(args.interval)


if __name__ == "__main__":
    sys.exit(main())
