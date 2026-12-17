"""Builds docs/lifeboat.gif (the README's 20-second story) from the browser
e2e screenshots in docs/screenshots/ (`bun run web:e2e` refreshes them).

    python3 scripts/make-gif.py      # needs Pillow; macOS fonts
"""
import os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
S = os.path.join(ROOT, "docs", "screenshots")
W, H = 960, 540
BG, TEAL, MUTED, WHITE = (9, 22, 34), (72, 226, 208), (150, 170, 185), (235, 242, 245)


def serif(n):
    return ImageFont.truetype("/System/Library/Fonts/Supplemental/Georgia.ttf", n)


def sans(n):
    return ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", n)


BEATS = [
    ("landing.png", "Crypto has no undo button.", "Lifeboat adds one: a Stellar smart wallet for families."),
    ("home.png", "Small spends go instantly.", "Above the daily cap, money waits and a guardian is told."),
    ("queued.png", "A big transfer waits 24h.", "$15 to a stranger: queued, visible, cancellable."),
    ("guardian-copilot.png", "The guardian sees why.", "The Copilot explains the risk. The veto is signed with ML-DSA-65."),
    ("lock.png", "Forced to unlock?", "A duress PIN opens a believable decoy wallet…"),
    ("decoy-home.png", "…that really pays.", "Meanwhile the real Lifeboat is frozen silently. Rescue goes only to your vault."),
    ("proof.png", "Don't trust us. Check.", "Every claim is re-checked live against Stellar testnet at /proof."),
]


def wrap(d, text, font, maxw):
    lines, cur = [], ""
    for w in text.split():
        t = (cur + " " + w).strip()
        if d.textlength(t, font=font) <= maxw:
            cur = t
        else:
            lines.append(cur)
            cur = w
    return lines + [cur]


def frame(i, f, title, sub):
    c = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(c)
    im = Image.open(os.path.join(S, f)).convert("RGB")
    if f == "landing.png":
        im = im.crop((0, 0, im.width, int(im.width * 0.58)))
        ph = im.resize((520, int(520 * im.height / im.width)), Image.LANCZOS)
        x0, y0 = W - ph.width - 24, (H - ph.height) // 2
    else:
        ph = im.resize((int(im.width * 500 / im.height), 500), Image.LANCZOS)
        x0, y0 = W - ph.width - 70, 20
    mask = Image.new("L", ph.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, ph.width - 1, ph.height - 1), radius=22, fill=255)
    sh = Image.new("RGBA", (ph.width + 40, ph.height + 40), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((20, 20, ph.width + 20, ph.height + 20), radius=24, fill=(0, 0, 0, 170))
    sh = sh.filter(ImageFilter.GaussianBlur(12))
    c.paste(sh, (x0 - 20, y0 - 14), sh)
    c.paste(ph, (x0, y0), mask)
    tw = x0 - 40 - 50
    d.text((40, 40), "LIFEBOAT", font=sans(15), fill=TEAL)
    y = 150
    for ln in wrap(d, title, serif(36), tw):
        d.text((40, y), ln, font=serif(36), fill=WHITE)
        y += 46
    y += 14
    for ln in wrap(d, sub, sans(19), tw):
        d.text((40, y), ln, font=sans(19), fill=MUTED)
        y += 27
    for k in range(len(BEATS)):
        d.ellipse((40 + k * 18, H - 46, 50 + k * 18, H - 36), fill=TEAL if k == i else (45, 65, 80))
    d.text((40, H - 28), "Live on Stellar testnet · lifeboat-theta.vercel.app", font=sans(13), fill=(110, 130, 145))
    return c


frames = [frame(i, *b) for i, b in enumerate(BEATS)]
seq, dur = [], []
for i, fr in enumerate(frames):
    seq.append(fr)
    dur.append(2600 if i else 2200)
    nxt = frames[(i + 1) % len(frames)]
    for a in (0.33, 0.66):
        seq.append(Image.blend(fr, nxt, a))
        dur.append(70)
pal = [f.convert("P", palette=Image.ADAPTIVE, colors=128, dither=Image.Dither.NONE) for f in seq]
out = os.path.join(ROOT, "docs", "lifeboat.gif")
pal[0].save(out, save_all=True, append_images=pal[1:], duration=dur, loop=0, optimize=True)
if os.environ.get("FRAME"):
    frames[int(os.environ["FRAME"])].save(os.environ.get("FRAME_OUT", "/dev/null"), "PNG")
print(f"docs/lifeboat.gif: {os.path.getsize(out) // 1024} KB, {sum(dur) / 1000:.1f} s")
