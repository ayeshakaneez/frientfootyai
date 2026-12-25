"""Match-clock ordering and mixed-format reel assembly. No database imports."""
import re
import subprocess
from pathlib import Path

import cv2

CLOCK = re.compile(r'(?<![\d:])(\d{1,3})(?:\s*\+\s*(\d{1,2}))?\s*:\s*([0-5]\d)(?!\d)')


def parse_clock(text):
    matches = list(CLOCK.finditer(str(text)))
    if len(matches) != 1:
        return None
    minute, extra, second = matches[0].groups()
    minute, second = int(minute), int(second)
    if minute > 130 or (extra is not None and minute not in (45, 90, 105, 120)):
        return None
    period = 1 if minute <= 45 else 2 if minute <= 90 else 3 if minute <= 105 else 4
    return {'period': period, 'seconds': (minute + int(extra or 0)) * 60 + second,
            'label': matches[0].group(0)}


def confirmed_clock(readings):
    """Two advancing readings at one screen position; return clip-start estimate."""
    for i, a in enumerate(readings):
        for b in readings[i + 1:]:
            dt = b['at'] - a['at']
            delta = b['seconds'] - a['seconds']
            if (a['period'] == b['period'] and dt >= .5 and delta > 0
                    and abs(delta - dt) <= 2 and abs(a['x'] - b['x']) < .08
                    and abs(a['y'] - b['y']) < .05):
                return {'period': a['period'], 'seconds': max(0, a['seconds'] - a['at']),
                        'label': a['label'], 'observed_at_seconds': a['at'], 'source': 'match_clock'}
    return None


def read_match_clock(video, ocr):
    if ocr is None:
        return None
    capture = cv2.VideoCapture(str(video))
    readings = []
    try:
        fps = capture.get(cv2.CAP_PROP_FPS) or 25
        duration = capture.get(cv2.CAP_PROP_FRAME_COUNT) / fps
        for at in (0, 1, 2, 4, 8, 12, 20, 30):
            if at >= duration:
                break
            capture.set(cv2.CAP_PROP_POS_MSEC, at * 1000)
            ok, frame = capture.read()
            if not ok:
                continue
            height, width = frame.shape[:2]
            # Broadcast clock graphics normally occupy the upper quarter.
            region = frame[:max(1, int(height * .25))]
            if width < 1280:
                region = cv2.resize(region, None, fx=1280 / width, fy=1280 / width)
            rh, rw = region.shape[:2]
            for text, confidence, box in ocr(region):
                clock = parse_clock(text)
                if clock and confidence >= .75:
                    readings.append({**clock, 'at': at, 'x': box[0] / rw, 'y': box[1] / rh})
            found = confirmed_clock(readings)
            if found:
                return found
    finally:
        capture.release()
    return None


def ordered_chunks(chunks):
    """Sort videos with clocks by match time, then keep the rest in upload order."""
    timed = []
    untimed = []
    for chunk in chunks:
        if chunk.get('excluded'):
            continue
        if chunk.get('clock'):
            timed.append(chunk)
        else:
            untimed.append(chunk)

    def match_time(chunk):
        clock = chunk['clock']
        return clock['period'], clock['seconds'], chunk['index']

    timed.sort(key=match_time)
    untimed.sort(key=lambda chunk: chunk['index'])
    return timed + untimed


def batch_ready(chunks):
    """A reel needs at least one included video and all included videos finished."""
    included_count = 0
    for chunk in chunks:
        if chunk.get('excluded'):
            continue
        included_count += 1
        if chunk.get('status') != 'completed':
            return False
    return included_count > 0


def combine_reels(paths, destination):
    """Normalize every input, including silent clips, before concatenating."""
    from highlights.encoder import ffmpeg_binary, probe, concat_clips
    import tempfile
    ffmpeg = ffmpeg_binary()
    if not ffmpeg:
        raise RuntimeError('FFmpeg is required to build the combined highlight.')
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='batch-render-', dir=destination.parent) as folder:
        normalized = []
        for index, path in enumerate(paths):
            info = probe(str(path))
            if info is None:
                raise RuntimeError('Cannot read one of the chunk highlights.')
            target = str(Path(folder) / f'{index}.mp4')
            command = [ffmpeg, '-nostdin', '-y', '-loglevel', 'error', '-i', str(path)]
            # FFmpeg needs a matching audio track in each input.
            if info.has_audio:
                audio_track = '0:a:0'
            else:
                command += ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']
                audio_track = '1:a:0'

            # Keep the original aspect ratio and pad the edges to reach 720p.
            video_filter = (
                'scale=1280:720:force_original_aspect_ratio=decrease,'
                'pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25'
            )
            command += [
                '-map', '0:v:0', '-map', audio_track, '-vf', video_filter,
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-shortest', '-movflags', '+faststart', target,
            ]
            result = subprocess.run(command, capture_output=True, timeout=1800)
            if result.returncode:
                error = result.stderr.decode(errors='replace')[-300:]
                raise RuntimeError('Could not normalize a chunk highlight: ' + error)
            normalized.append(target)
        if not concat_clips(normalized, str(destination)):
            raise RuntimeError('Could not join the combined highlight.')
