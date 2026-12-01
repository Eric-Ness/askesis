"""Writes askesis/sounds/alert.wav: a rising three-note chime, played twice.

Run it again after changing the notes or volume:
    python tools/make_alert_sound.py
"""
import math
import struct
import wave
from pathlib import Path

RATE = 44100
VOLUME = 0.9  # close to full scale, so it's loud at whatever the Windows volume is
NOTES = [659.25, 830.61, 987.77]  # E5, G#5, B5: an E major chord, bright and easy to hear over music
NOTE_SECONDS = 0.18
GAP_SECONDS = 0.04
REPEAT_GAP_SECONDS = 0.25

OUT = Path(__file__).resolve().parent.parent / "askesis" / "sounds" / "alert.wav"


def note(freq):
    samples = []
    count = int(RATE * NOTE_SECONDS)
    for i in range(count):
        t = i / RATE
        # Quick attack and a decay, like a struck bell, with an octave overtone for brightness.
        envelope = min(1.0, i / (RATE * 0.005)) * math.exp(-3.5 * t / NOTE_SECONDS)
        wave_value = math.sin(2 * math.pi * freq * t) + 0.35 * math.sin(4 * math.pi * freq * t)
        samples.append(VOLUME * envelope * wave_value / 1.35)
    return samples


def silence(seconds):
    return [0.0] * int(RATE * seconds)


def main():
    phrase = []
    for freq in NOTES:
        phrase += note(freq) + silence(GAP_SECONDS)
    # The last note rings longer.
    phrase += note(NOTES[-1] * 2) + silence(REPEAT_GAP_SECONDS)
    samples = phrase * 2

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(OUT), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(b"".join(struct.pack("<h", int(max(-1, min(1, s)) * 32767)) for s in samples))
    print(f"wrote {OUT} ({len(samples) / RATE:.1f} s)")


if __name__ == "__main__":
    main()
