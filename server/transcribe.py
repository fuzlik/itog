"""One private job. Read a seekable file on stdin, emit progress and a transcript as NDJSON."""
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys

BUNDLED = '--bundled' in sys.argv
HERE = Path(__file__).resolve().parent
ROOT = HERE if BUNDLED else HERE.parent / 'local-data' / 'audio'
RATE = 16000
SECONDS = 2 * 60 * 60
# Limit both the allowed demuxers and the input to the inherited descriptor.
# No URL, file path, playlist, subtitle or sidecar from the recording is opened.
INPUT = [
    '-v', 'error', '-protocol_whitelist', 'fd',
    '-format_whitelist', 'wav,mp3,mov,aac,ogg,flac,matroska',
    '-i', 'fd:',
]


class AudioError(Exception):
    pass


def tool(name):
    return str(ROOT / 'bin' / name) if BUNDLED else name


def emit(**event):
    print(json.dumps(event, ensure_ascii=False), flush=True)


def probe():
    info = subprocess.run(
        [tool('ffprobe'), *INPUT, '-select_streams', 'a:0',
         '-show_entries', 'stream=codec_type:format=duration', '-of', 'json'],
        stdin=sys.stdin, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30,
    )
    os.lseek(0, 0, os.SEEK_SET)
    if info.returncode:
        raise AudioError('invalid')
    data = json.loads(info.stdout)
    if not data.get('streams'):
        raise AudioError('invalid')
    # Some webm/opus recordings have no duration field. Count actual samples too.
    duration = float(data['format'].get('duration', 0))
    if not math.isfinite(duration) or duration > SECONDS + 1:
        raise AudioError('long')
    return duration


def timestamp(sample):
    minutes, seconds = divmod(sample // RATE, 60)
    hours, minutes = divmod(minutes, 60)
    return (f'{hours:02}:' if hours else '') + f'{minutes:02}:{seconds:02}'


def timed_lines(result, start, length):
    """Split a VAD span only at sentence breaks with a matching CTC pause."""
    raw = result.text
    tokens = result.tokens
    times = result.timestamps
    offset, sample = 0, start
    # GigaAM uses character tokens. If that changes, a span timestamp is
    # preferable to inferring where words start from their written length.
    if len(raw) == len(tokens) == len(times) and ''.join(tokens) == raw:
        for boundary in re.finditer(r'(?<=[.!?])\s+(?=[А-ЯЁA-Z0-9])', raw):
            cursor = boundary.end()
            onset = times[cursor]
            if not (math.isfinite(onset) and 0.5 <= onset - times[boundary.start() - 1]
                    and onset * RATE < length):
                continue
            # Start slightly before the first CTC spike to retain the consonant.
            following = start + int((onset - 0.2) * RATE)
            if following // RATE <= sample // RATE:
                continue
            yield sample, ' '.join(raw[offset:boundary.start()].split())
            sample, offset = following, cursor
    if text := ' '.join(raw[offset:].split()):
        yield sample, text


def load_models():
    config = sherpa_onnx.VadModelConfig()
    activity = config.silero_vad
    activity.model = str(ROOT / 'silero_vad.onnx')
    activity.threshold = 0.35
    activity.min_speech_duration = 0.15
    activity.min_silence_duration = 0.5
    activity.max_speech_duration = 20
    config.sample_rate = RATE
    if not config.validate():
        raise AudioError('unavailable')
    detector = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=40)
    recognizer = sherpa_onnx.OfflineRecognizer.from_nemo_ctc(
        model=str(ROOT / 'model.int8.onnx'), tokens=str(ROOT / 'tokens.txt'),
        num_threads=3, sample_rate=RATE, feature_dim=64, debug=False,
    )
    return detector, recognizer, activity.window_size


def transcribe(duration):
    detector, recognizer, window = load_models()
    lines = []
    total = 0
    progress = 0
    # Warm up on silence so an initial consonant at 0:00 survives segmentation.
    # Whole windows keep subsequent frame boundaries stable.
    lead = 16 * window
    detector.accept_waveform(np.zeros(lead, dtype=np.float32))

    def recognize_segments():
        while not detector.empty():
            segment = detector.front
            stream = recognizer.create_stream()
            samples = segment.samples
            stream.accept_waveform(RATE, samples)
            recognizer.decode_stream(stream)
            start = segment.start - lead
            for sample, text in timed_lines(stream.result, start, len(samples)):
                lines.append(f'[{timestamp(max(0, sample))}] {text}')
            detector.pop()

    # Fixed-size reads and bounded VAD windows keep memory independent of audio duration.
    # Limit decoded audio even for truncated files and inaccurate container metadata.
    with subprocess.Popen(
        [tool('ffmpeg'), '-nostdin', '-xerror', '-threads', '2', *INPUT,
         '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', str(RATE),
         '-t', str(SECONDS + 2), '-f', 's16le', 'pipe:1'],
        stdin=sys.stdin, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    ) as decoder:
        try:
            emit(stage='recognize', percent=0)
            while raw := decoder.stdout.read(window * 2 * 32):
                samples = np.frombuffer(raw, dtype='<i2').astype(np.float32) / 32768
                total += len(samples)
                if total > (SECONDS + 1) * RATE:
                    raise AudioError('long')
                for i in range(0, len(samples), window):
                    detector.accept_waveform(samples[i:i + window])
                recognize_segments()
                percent = min(99, int(total * 100 / RATE / duration)) if duration > 0 else 0
                if percent != progress:
                    emit(stage='recognize', percent=percent)
                    progress = percent
            if decoder.wait() or not total:
                raise AudioError('invalid')
            # Give the detector enough silence to return the last utterance, even
            # when the recording stopped in the middle of a VAD window.
            detector.accept_waveform(np.zeros(RATE, dtype=np.float32))
            detector.flush()
            recognize_segments()
        finally:
            if decoder.poll() is None:
                decoder.kill()
    if not lines:
        raise AudioError('silent')
    emit(text='\n'.join(lines), duration=round(total / RATE, 3))


if __name__ == '__main__':
    try:
        if '--check' in sys.argv:
            for name in ['ffmpeg', 'ffprobe']:
                result = subprocess.run([tool(name), '-hide_banner', '-protocols'], capture_output=True, timeout=10)
                if b'fd' not in result.stdout.split():
                    raise AudioError('unavailable')
        else:
            duration = probe()
        import numpy as np
        import sherpa_onnx
        if '--check' in sys.argv:
            load_models()
            emit(available=True)
        else:
            transcribe(duration)
    except AudioError as error:
        emit(error=str(error))
    except (ImportError, FileNotFoundError):
        emit(error='unavailable')
    except subprocess.TimeoutExpired:
        emit(error='timeout')
    except Exception:
        emit(error='failed')
