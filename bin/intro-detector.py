#!/usr/bin/env python3
"""Background media analysis for the web player.

Scans the videos directory for finished archives and writes small sidecar
files next to each video:

``<video stem>.intro.json``
    Where the streamer starts talking, from Silero VAD (an ONNX
    voice-activity model) over the opening audio. Drives "Skip intro".

        {"version": 1, "speech_start": 412.3, "analyzed_seconds": 480.0}

``<video stem>.audio.m4a``
    The audio track copied out of the video (no re-encode). The player's
    audio-only mode streams this instead of the video to save data.

``<video stem>.breaks.json``
    Long stretches with no talking anywhere in the video (BRB screens, AFK,
    ad breaks), from a VAD pass over the whole audio. Drives "Skip break".

        {"version": 1, "breaks": [[3605.2, 4210.0]], "analyzed_seconds": 43200.0}

Each pass runs over the whole library before the next one starts, newest
videos first: intros (seconds per video), then audio copies (disk-bound),
then breaks (several minutes of CPU per long stream).

Usage:
    intro-detector.py --watch                 # loop forever (supervisord)
    intro-detector.py --once                  # one pass over the library
    intro-detector.py --file path/to/video.mp4 [--force] [--print]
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
from typing import Iterator

import numpy as np
import onnxruntime

INTRO_VERSION = 1
BREAKS_VERSION = 1
SAMPLE_RATE = 16000
FRAME = 512                      # 32 ms per VAD frame at 16 kHz
CONTEXT = 64                     # Silero v5+ prepends 64 samples of context
FRAME_SECONDS = FRAME / SAMPLE_RATE

SPEECH_PROB = 0.6                # frame counts as speech above this
WINDOW_SECONDS = 20.0            # sustained-speech window (intro)
WINDOW_SPEECH_FRACTION = 0.35    # share of the window that must be speech
MIN_RUN_SECONDS = 0.25           # shortest run that can start the window
LEAD_IN_SECONDS = 1.0            # start the skip slightly before speech
SETTLE_SECONDS = 15 * 60         # skip files modified more recently (still writing)

# Breaks: speech "events" are runs of at least BREAK_RUN_SECONDS. A short event
# with no other speech within BREAK_ISOLATION_SECONDS is treated as noise (a
# vocal sample in BRB music, a sound alert) so it can't split a break.
BREAK_RUN_SECONDS = 0.5
BREAK_SOLID_EVENT_SECONDS = 1.5
BREAK_ISOLATION_SECONDS = 10.0
BREAK_TAIL_PAD_SECONDS = 2.0     # keep the end of the last sentence before a break

DEFAULT_MODEL = Path(__file__).with_name("silero_vad.onnx")


def log(msg: str) -> None:
    print(f"[intro-detector] {msg}", flush=True)


def env_enabled(name: str, default: bool = True) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() not in ("0", "false", "no", "off")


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


class AudioFrames:
    """Decode a media file to 16 kHz mono and yield VAD frames.

    ``frames`` counts the frames yielded so far; ``close()`` stops ffmpeg early.
    """

    def __init__(self, media: Path, max_seconds: float | None):
        cmd = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error"]
        if max_seconds is not None:
            cmd += ["-t", str(max_seconds)]
        cmd += ["-i", str(media), "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "s16le", "-"]
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.frames = 0

    def __iter__(self) -> Iterator[np.ndarray]:
        bytes_per_frame = FRAME * 2
        buf = b""
        assert self.proc.stdout is not None
        while True:
            chunk = self.proc.stdout.read(bytes_per_frame * 1024)
            if not chunk:
                return
            buf += chunk
            usable = len(buf) - (len(buf) % bytes_per_frame)
            samples = np.frombuffer(buf[:usable], dtype=np.int16).astype(np.float32) / 32768.0
            buf = buf[usable:]
            for frame in samples.reshape(-1, FRAME):
                yield frame
                self.frames += 1

    @property
    def seconds(self) -> float:
        return self.frames * FRAME_SECONDS

    def close(self) -> None:
        self.proc.kill()
        self.proc.wait()
        if self.frames == 0 and self.proc.returncode not in (0, -9):
            err = self.proc.stderr.read().decode(errors="replace").strip() if self.proc.stderr else ""
            raise RuntimeError(f"ffmpeg could not decode audio: {err[:300]}")


def find_speech_start(media: Path, vad: SileroVad, max_seconds: float) -> tuple[float | None, float]:
    """Return (speech_start_seconds_or_None, seconds_analyzed)."""
    vad.reset()
    window_frames = int(WINDOW_SECONDS / FRAME_SECONDS)
    needed = int(window_frames * WINDOW_SPEECH_FRACTION)
    min_run = max(1, int(MIN_RUN_SECONDS / FRAME_SECONDS))

    window: deque[bool] = deque(maxlen=window_frames)
    speech_in_window = 0
    run_starts: deque[int] = deque()   # frame indexes where qualifying runs start
    run_len = 0
    result: float | None = None

    audio = AudioFrames(media, max_seconds)
    try:
        for frame_index, frame in enumerate(audio):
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
    finally:
        audio.close()

    return (round(result, 1) if result is not None else None), round(audio.seconds, 1)


def speech_events(media: Path, vad: SileroVad) -> tuple[list[tuple[float, float]], float]:
    """Return ([(start, end), ...] speech runs over the whole file, seconds analyzed)."""
    vad.reset()
    min_run = max(1, int(BREAK_RUN_SECONDS / FRAME_SECONDS))
    events: list[tuple[float, float]] = []
    run_start = -1

    audio = AudioFrames(media, None)
    try:
        for frame_index, frame in enumerate(audio):
            if vad(frame) >= SPEECH_PROB:
                if run_start < 0:
                    run_start = frame_index
            elif run_start >= 0:
                if frame_index - run_start >= min_run:
                    events.append((run_start * FRAME_SECONDS, frame_index * FRAME_SECONDS))
                run_start = -1
        if run_start >= 0 and audio.frames - run_start >= min_run:
            events.append((run_start * FRAME_SECONDS, audio.frames * FRAME_SECONDS))
    finally:
        audio.close()
    return events, audio.seconds


def find_breaks(events: list[tuple[float, float]], min_break_seconds: float) -> list[list[float]]:
    """Gaps of at least min_break_seconds between solid speech.

    The silence before the first speech (the intro) and after the last speech
    (the outro) are not breaks.
    """
    solid: list[tuple[float, float]] = []
    for i, (start, end) in enumerate(events):
        if end - start >= BREAK_SOLID_EVENT_SECONDS:
            solid.append((start, end))
            continue
        prev_end = events[i - 1][1] if i > 0 else float("-inf")
        next_start = events[i + 1][0] if i + 1 < len(events) else float("inf")
        if start - prev_end <= BREAK_ISOLATION_SECONDS or next_start - end <= BREAK_ISOLATION_SECONDS:
            solid.append((start, end))

    breaks: list[list[float]] = []
    for (_, prev_end), (next_start, _) in zip(solid, solid[1:]):
        if next_start - prev_end >= min_break_seconds:
            start = prev_end + BREAK_TAIL_PAD_SECONDS
            end = max(start, next_start - LEAD_IN_SECONDS)
            breaks.append([round(start, 1), round(end, 1)])
    return breaks


def sidecar(media: Path, suffix: str) -> Path:
    return media.with_suffix(suffix)


def write_json(path: Path, payload: dict) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({**payload, "detected_at": int(time.time())}))
    os.replace(tmp, path)


def find_videos(root: Path):
    for dirpath, dirnames, filenames in os.walk(root):
        # Ganymede's temp/in-progress HLS lives outside the videos dir, but be safe.
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        in_hls_dir = dirpath.endswith("-video_hls")
        for name in filenames:
            if name.endswith("-video.mp4") or (in_hls_dir and name.endswith(".m3u8")):
                yield Path(dirpath) / name


def settled(media: Path) -> bool:
    try:
        return time.time() - media.stat().st_mtime > SETTLE_SECONDS
    except OSError:
        return False


def json_current(path: Path, version: int) -> bool:
    try:
        return json.loads(path.read_text()).get("version") == version
    except (OSError, ValueError):
        return False


def has_audio_copy(media: Path) -> bool:
    try:
        return sidecar(media, ".audio.m4a").stat().st_size > 0
    except OSError:
        return False


class Analyzer:
    def __init__(self, vad: SileroVad, intro_max_seconds: float, min_break_seconds: float,
                 audio_enabled: bool, breaks_enabled: bool):
        self.vad = vad
        self.intro_max_seconds = intro_max_seconds
        self.min_break_seconds = min_break_seconds
        self.audio_enabled = audio_enabled
        self.breaks_enabled = breaks_enabled

    # --- intro -----------------------------------------------------------
    def needs_intro(self, media: Path) -> bool:
        return not json_current(sidecar(media, ".intro.json"), INTRO_VERSION) and settled(media)

    def intro(self, media: Path) -> None:
        started = time.time()
        speech_start, analyzed = find_speech_start(media, self.vad, self.intro_max_seconds)
        write_json(sidecar(media, ".intro.json"), {
            "version": INTRO_VERSION, "speech_start": speech_start, "analyzed_seconds": analyzed,
        })
        found = f"speech at {speech_start:.1f}s" if speech_start is not None else "no speech found"
        log(f"{media}: intro: {found} (scanned {analyzed:.0f}s in {time.time() - started:.0f}s)")

    # --- audio-only copy -------------------------------------------------
    def needs_audio(self, media: Path) -> bool:
        return self.audio_enabled and not has_audio_copy(media) and settled(media)

    def audio(self, media: Path) -> None:
        started = time.time()
        out = sidecar(media, ".audio.m4a")
        tmp = out.with_name(out.name + ".part")
        cmd = [
            "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(media), "-map", "0:a:0", "-vn", "-sn", "-dn", "-c:a", "copy",
            "-movflags", "+faststart", "-f", "mp4", str(tmp),
        ]
        proc = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        if proc.returncode != 0:
            tmp.unlink(missing_ok=True)
            raise RuntimeError(f"ffmpeg audio copy failed: {proc.stderr.decode(errors='replace').strip()[:300]}")
        os.replace(tmp, out)
        size_mb = out.stat().st_size / 1e6
        log(f"{media}: audio-only copy written ({size_mb:.0f} MB in {time.time() - started:.0f}s)")

    # --- breaks ----------------------------------------------------------
    def needs_breaks(self, media: Path) -> bool:
        return self.breaks_enabled and not json_current(sidecar(media, ".breaks.json"), BREAKS_VERSION) and settled(media)

    def breaks(self, media: Path) -> None:
        started = time.time()
        # The audio copy is far smaller than the video, so decode from it when present.
        source = sidecar(media, ".audio.m4a") if has_audio_copy(media) else media
        events, analyzed = speech_events(source, self.vad)
        found = find_breaks(events, self.min_break_seconds)
        write_json(sidecar(media, ".breaks.json"), {
            "version": BREAKS_VERSION, "breaks": found, "analyzed_seconds": round(analyzed, 1),
            "min_break_seconds": self.min_break_seconds,
        })
        total = sum(end - start for start, end in found)
        log(f"{media}: breaks: {len(found)} found, {total / 60:.0f} min total "
            f"(scanned {analyzed / 60:.0f} min in {time.time() - started:.0f}s)")

    # --- passes ----------------------------------------------------------
    def run_pass(self, videos: list[Path], needs, work) -> None:
        for media in [m for m in videos if needs(m)]:
            try:
                work(media)
            except Exception as exc:  # keep going; one bad file shouldn't stop the loop
                log(f"{media}: {work.__name__} failed: {exc}")

    def scan_once(self, root: Path) -> None:
        # Newest archives first: those are the ones about to be watched.
        videos = sorted(find_videos(root), key=lambda m: m.stat().st_mtime, reverse=True)
        self.run_pass(videos, self.needs_intro, self.intro)
        self.run_pass(videos, self.needs_audio, self.audio)
        self.run_pass(videos, self.needs_breaks, self.breaks)

    def file(self, media: Path, force: bool) -> None:
        if force or self.needs_intro(media) or not sidecar(media, ".intro.json").exists():
            self.intro(media)
        if self.audio_enabled and (force or not has_audio_copy(media)):
            self.audio(media)
        if self.breaks_enabled and (force or self.needs_breaks(media) or not sidecar(media, ".breaks.json").exists()):
            self.breaks(media)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--videos-dir", default=os.environ.get("VIDEOS_DIR", "/data/videos"))
    parser.add_argument("--model", default=os.environ.get("INTRO_DETECTOR_MODEL", str(DEFAULT_MODEL)))
    parser.add_argument("--max-minutes", type=float, default=float(os.environ.get("INTRO_DETECTOR_MAX_MINUTES", "45")))
    parser.add_argument("--break-minutes", type=float, default=float(os.environ.get("BREAK_DETECTOR_MIN_MINUTES", "4")))
    parser.add_argument("--interval", type=int, default=int(os.environ.get("INTRO_DETECTOR_INTERVAL", "600")))
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--watch", action="store_true")
    mode.add_argument("--once", action="store_true")
    mode.add_argument("--file")
    parser.add_argument("--force", action="store_true", help="re-analyze even if results exist")
    parser.add_argument("--print", action="store_true", help="with --file: print results instead of writing them")
    args = parser.parse_args()

    if not env_enabled("INTRO_DETECTOR_ENABLED"):
        log("disabled by INTRO_DETECTOR_ENABLED")
        while args.watch:
            time.sleep(86400)
        return 0

    analyzer = Analyzer(
        SileroVad(Path(args.model)),
        intro_max_seconds=args.max_minutes * 60,
        min_break_seconds=args.break_minutes * 60,
        audio_enabled=env_enabled("AUDIO_ONLY_ENABLED"),
        breaks_enabled=env_enabled("BREAK_DETECTOR_ENABLED"),
    )

    if args.file:
        media = Path(args.file)
        if args.print:
            speech_start, analyzed = find_speech_start(media, analyzer.vad, analyzer.intro_max_seconds)
            events, total = speech_events(media, analyzer.vad)
            print(json.dumps({
                "speech_start": speech_start,
                "intro_analyzed_seconds": analyzed,
                "breaks": find_breaks(events, analyzer.min_break_seconds),
                "analyzed_seconds": round(total, 1),
            }))
        else:
            analyzer.file(media, args.force)
        return 0

    root = Path(args.videos_dir)
    if args.once:
        analyzer.scan_once(root)
        return 0

    log(f"watching {root} every {args.interval}s (intro: first {args.max_minutes:g} min; "
        f"audio-only copies: {'on' if analyzer.audio_enabled else 'off'}; "
        f"breaks of {args.break_minutes:g}+ min: {'on' if analyzer.breaks_enabled else 'off'})")
    while True:
        try:
            analyzer.scan_once(root)
        except Exception as exc:
            log(f"scan failed: {exc}")
        time.sleep(args.interval)


if __name__ == "__main__":
    sys.exit(main())
