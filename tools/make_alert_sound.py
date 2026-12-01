"""Writes askesis/sounds/alert.wav: a rising three-note chime, played three times.

Run it again after changing the notes or volume:
    python tools/make_alert_sound.py
"""
import math
import struct
import wave
from pathlib import Path

RATE = 44100
# B5, D#6, F#6, then B6: a B major chord. Ears are most sensitive around 1 to 4 kHz,
# so these sound louder than lower notes at the same level.
NOTES = [987.77, 1244.51, 1479.98]
TOP_NOTE = 1975.53
NOTE_SECONDS = 0.16
TOP_NOTE_SECONDS = 0.32
GAP_SECONDS = 0.03
REPEATS = 3
REPEAT_GAP_SECONDS = 0.18
# Soft clipping squeezes the waveform toward full scale, so the average level (what you
# hear as loudness) sits near the maximum. Higher is louder and harsher.
DRIVE = 3.0

OUT = Path(__file__).resolve().parent.parent / "askesis" / "sounds" / "alert.wav"


def note(freq, seconds):
    samples = []
    count = int(RATE * seconds)
    attack = RATE * 0.004
    release = RATE * 0.03
    for i in range(count):
        t = i / RATE
        # Full strength for the whole note, with short ramps at each end to avoid clicks.
        envelope = min(1.0, i / attack, (count - i) / release)
        # Overtones at 2x and 3x make it brighter and easier to pick out over other sounds.
        tone = math.sin(2 * math.pi * freq * t) + 0.5 * math.sin(4 * math.pi * freq * t) + 0.3 * math.sin(6 * math.pi * freq * t)
        samples.append(math.tanh(DRIVE * envelope * tone / 1.8) / math.tanh(DRIVE))
    return samples


def silence(seconds):
    return [0.0] * int(RATE * seconds)


def main():
    phrase = []
    for freq in NOTES:
        phrase += note(freq, NOTE_SECONDS) + silence(GAP_SECONDS)
    phrase += note(TOP_NOTE, TOP_NOTE_SECONDS) + silence(REPEAT_GAP_SECONDS)
    samples = phrase * REPEATS

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(OUT), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(b"".join(struct.pack("<h", int(max(-1, min(1, s)) * 32767)) for s in samples))
    rms = math.sqrt(sum(s * s for s in samples) / len(samples))
    print(f"wrote {OUT} ({len(samples) / RATE:.1f} s, peak {max(map(abs, samples)):.2f}, RMS {rms:.3f})")


if __name__ == "__main__":
    main()
