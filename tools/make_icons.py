"""Draws the Askesis icons: a navy disc with a gold check.

    python tools/make_icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

WEB = Path(__file__).resolve().parent.parent / "web"
NAVY = (31, 45, 74, 255)
GOLD = (224, 177, 77, 255)
PAPER = (247, 243, 234, 255)
SCALE = 4  # draw large, then shrink, for smooth edges


def check(draw, size, inset, width, colour):
    """The check mark, placed relative to a square of `size` with `inset` padding."""
    span = size - 2 * inset
    points = [(inset + span * x, inset + span * y) for x, y in ((0.27, 0.52), (0.43, 0.68), (0.74, 0.35))]
    draw.line(points, fill=colour, width=int(span * width), joint="curve")


def icon(size, background=None, disc_inset=0.03, check_inset=0.03):
    big = size * SCALE
    img = Image.new("RGBA", (big, big), background or (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    pad = big * disc_inset
    draw.ellipse((pad, pad, big - pad, big - pad), fill=NAVY)
    check(draw, big, big * check_inset, 0.1, GOLD)
    return img.resize((size, size), Image.LANCZOS)


def main():
    (WEB / "public").mkdir(exist_ok=True)
    icon(256).save(WEB / "icon.png")
    icon(64).save(WEB / "favicon.png")
    icon(192).save(WEB / "public" / "icon-192.png")
    icon(512).save(WEB / "public" / "icon-512.png")
    # Maskable icons get cropped to a circle or squircle, so keep the mark well inside the safe zone.
    icon(512, background=NAVY, disc_inset=0.0, check_inset=0.18).save(WEB / "public" / "icon-maskable-512.png")
    # iOS rounds the corners itself and doesn't allow transparency.
    icon(180, background=PAPER, disc_inset=0.08, check_inset=0.08).convert("RGB").save(WEB / "public" / "apple-touch-icon.png")
    # Android shows the badge as a single-colour silhouette, so draw only the check in white.
    big = 96 * SCALE
    badge = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    check(ImageDraw.Draw(badge), big, 0, 0.14, (255, 255, 255, 255))
    badge.resize((96, 96), Image.LANCZOS).save(WEB / "public" / "badge-96.png")
    print("icons written")


if __name__ == "__main__":
    main()
