from pathlib import Path
import math
import shutil
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = Path(r"C:\Users\raych\Claude\Projects\CashGrab\outputs\boardroom-visual-assets")
SRC = Path(r"C:\Users\raych\OneDrive\Documents\FootbMac Working Dir\france vs morocco")

COLORS = {
    "ink": (12, 18, 32, 255),
    "muted": (75, 87, 108, 255),
    "magenta": (181, 28, 118, 255),
    "pink": (232, 0, 130, 255),
    "cyan": (0, 231, 231, 255),
    "blue": (34, 86, 136, 255),
    "navy": (15, 38, 74, 255),
    "cream": (250, 246, 235, 255),
    "coral": (239, 51, 64, 255),
    "gold": (255, 176, 32, 255),
    "white": (255, 255, 255, 255),
}


def font(size, bold=False):
    candidates = [
        r"C:\Windows\Fonts\arialbd.ttf" if bold else r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\segoeuib.ttf" if bold else r"C:\Windows\Fonts\segoeui.ttf",
    ]
    for p in candidates:
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def copy_player_icons():
    players = sorted(SRC.glob("player_*.png"))[:10]
    copied = []
    for i, src in enumerate(players, 1):
        dest = OUT / f"player_icon_{i:02d}_{src.stem.replace('player_', '')}.png"
        shutil.copy2(src, dest)
        copied.append(dest)
    return copied


def circular_icon(path, size=118, ring=(0, 231, 231, 255), ring_w=7):
    img = Image.open(path).convert("RGBA").resize((size, size), Image.LANCZOS)
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    d.ellipse((ring_w, ring_w, size - ring_w, size - ring_w), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    dd = ImageDraw.Draw(out)
    dd.ellipse((ring_w // 2, ring_w // 2, size - ring_w // 2, size - ring_w // 2), outline=ring, width=ring_w)
    return out


def draw_glow_line(draw, pts, fill, width=8):
    for glow_w, alpha in [(width + 14, 45), (width + 8, 75), (width, 230)]:
        rgba = (fill[0], fill[1], fill[2], alpha)
        draw.line(pts, fill=rgba, width=glow_w, joint="curve")


def make_intelligence_head(players):
    W, H = 1200, 1200
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im, "RGBA")

    # Head silhouette scaffold.
    head = [(305, 285), (380, 165), (560, 110), (735, 155), (840, 285), (835, 470),
            (760, 580), (738, 702), (640, 724), (640, 850), (498, 850), (498, 722),
            (402, 690), (330, 575), (290, 452)]
    d.line(head + [head[0]], fill=(12, 18, 32, 210), width=18, joint="curve")
    d.line(head + [head[0]], fill=COLORS["cyan"], width=5, joint="curve")
    d.arc((365, 260, 810, 690), 210, 345, fill=(255, 255, 255, 80), width=4)

    # Tactical movement lines shaped like neural paths.
    paths = [
        [(430, 300), (500, 245), (610, 250), (718, 308)],
        [(388, 438), (495, 398), (610, 420), (760, 410)],
        [(430, 555), (525, 505), (650, 520), (747, 575)],
        [(520, 665), (585, 585), (660, 650), (690, 730)],
        [(580, 250), (578, 400), (585, 565), (570, 720)],
    ]
    for p in paths:
        draw_glow_line(d, p, COLORS["cyan"], 7)
    for x, y in [(500, 245), (610, 250), (495, 398), (610, 420), (650, 520), (585, 585), (570, 720)]:
        d.ellipse((x - 10, y - 10, x + 10, y + 10), fill=COLORS["gold"])

    # Player nodes form the "intelligence" head.
    positions = [
        (558, 148), (420, 260), (716, 270), (365, 435), (585, 390),
        (800, 435), (435, 590), (585, 610), (730, 585), (585, 760),
    ]
    rings = [COLORS["cyan"], COLORS["blue"], COLORS["coral"], COLORS["cyan"], COLORS["gold"],
             COLORS["cyan"], COLORS["coral"], COLORS["blue"], COLORS["cyan"], COLORS["gold"]]
    for p, xy, ring in zip(players, positions, rings):
        icon = circular_icon(p, 120, ring, 8)
        im.alpha_composite(icon, (xy[0] - 60, xy[1] - 60))

    # Small data sparks.
    for angle in range(0, 360, 24):
        r = 430 + (angle % 48)
        x = 590 + int(math.cos(math.radians(angle)) * r)
        y = 520 + int(math.sin(math.radians(angle)) * r * 0.82)
        d.ellipse((x - 5, y - 5, x + 5, y + 5), fill=(0, 231, 231, 130))

    im.save(OUT / "01_intelligence_head_player_nodes.png")


def make_data_icon():
    W, H = 720, 720
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im, "RGBA")
    cx, cy = 360, 360
    # soft halo
    halo = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    hd = ImageDraw.Draw(halo, "RGBA")
    hd.ellipse((120, 100, 600, 620), fill=(0, 231, 231, 45))
    halo = halo.filter(ImageFilter.GaussianBlur(30))
    im.alpha_composite(halo)
    # database cylinder
    d.ellipse((170, 118, 550, 250), outline=COLORS["cyan"], width=18, fill=(15, 38, 74, 230))
    d.rectangle((170, 184, 550, 525), fill=(15, 38, 74, 230), outline=None)
    d.line((170, 184, 170, 525), fill=COLORS["cyan"], width=18)
    d.line((550, 184, 550, 525), fill=COLORS["cyan"], width=18)
    d.ellipse((170, 459, 550, 591), outline=COLORS["cyan"], width=18, fill=(15, 38, 74, 245))
    for y in [300, 405]:
        d.arc((170, y - 66, 550, y + 66), 0, 180, fill=(255, 255, 255, 130), width=8)
    # simple rows/dots
    for y in [312, 392, 472]:
        d.ellipse((250, y - 10, 270, y + 10), fill=COLORS["gold"])
        d.rounded_rectangle((298, y - 9, 470, y + 9), radius=9, fill=(255, 255, 255, 200))
    im.save(OUT / "02_common_data_icon.png")


def draw_building(d, x, y, w, h, color, roof=None, label=None):
    d.rounded_rectangle((x, y, x + w, y + h), radius=8, fill=color, outline=(255, 255, 255, 115), width=2)
    if roof == "triangle":
        d.polygon([(x - 8, y), (x + w / 2, y - 56), (x + w + 8, y)], fill=COLORS["coral"])
    if label:
        d.text((x + 12, y + 12), label, fill=COLORS["white"], font=font(22, True))
    cols = max(2, w // 42)
    rows = max(2, h // 50)
    for i in range(cols):
        for j in range(rows):
            wx = x + 18 + i * 42
            wy = y + 52 + j * 48
            if wx + 20 < x + w and wy + 20 < y + h:
                d.rounded_rectangle((wx, wy, wx + 22, wy + 20), radius=3, fill=(250, 246, 235, 185))


def make_society_background():
    W, H = 1920, 1080
    im = Image.new("RGBA", (W, H), COLORS["cream"])
    d = ImageDraw.Draw(im, "RGBA")
    # sky gradients via bands
    for y in range(H):
        t = y / H
        r = int(250 * (1 - t) + 225 * t)
        g = int(246 * (1 - t) + 232 * t)
        b = int(235 * (1 - t) + 242 * t)
        d.line((0, y, W, y), fill=(r, g, b, 255))

    # abstract network arcs
    for off, col in [(0, (0, 231, 231, 80)), (120, (232, 0, 130, 50)), (240, (34, 86, 136, 60))]:
        d.arc((-180 + off, 70, 980 + off, 1230), 205, 350, fill=col, width=8)
    for x in range(90, W, 230):
        d.ellipse((x - 6, 238 - 6, x + 6, 238 + 6), fill=(0, 231, 231, 120))
        d.line((x, 238, min(W, x + 170), 360), fill=(0, 231, 231, 55), width=3)

    # ground / roads
    d.polygon([(0, 760), (1920, 625), (1920, 1080), (0, 1080)], fill=(226, 232, 240, 255))
    d.polygon([(660, 1080), (950, 635), (1125, 635), (1440, 1080)], fill=(29, 44, 68, 255))
    d.line((1000, 680, 1040, 1080), fill=COLORS["gold"], width=8)
    d.line((1072, 680, 1190, 1080), fill=(255, 255, 255, 90), width=4)

    # city / institutions / shops / factories / shipyard
    draw_building(d, 90, 510, 210, 270, COLORS["blue"], "triangle", "CIVIC")
    draw_building(d, 360, 430, 250, 360, COLORS["navy"], None, "OFFICE")
    draw_building(d, 650, 540, 190, 220, COLORS["magenta"], None, "RETAIL")
    draw_building(d, 1250, 410, 280, 380, COLORS["blue"], None, "CORP")
    draw_building(d, 1580, 570, 240, 210, (92, 101, 122, 255), None, "FACTORY")
    for x in [1598, 1668, 1738]:
        d.rectangle((x, 485, x + 42, 570), fill=(92, 101, 122, 255))
        d.polygon([(x, 485), (x + 21, 450), (x + 42, 485)], fill=COLORS["coral"])
    # houses
    for i, x in enumerate([1040, 1125, 1210]):
        d.rectangle((x, 640, x + 78, 740), fill=(255, 255, 255, 235), outline=(34, 86, 136, 150), width=2)
        d.polygon([(x - 10, 640), (x + 39, 594), (x + 88, 640)], fill=[COLORS["coral"], COLORS["gold"], COLORS["magenta"]][i])
        d.rectangle((x + 30, 692, x + 49, 740), fill=COLORS["navy"])
    # shipyard / cranes
    d.rectangle((80, 840, 560, 930), fill=(34, 86, 136, 210))
    d.polygon([(110, 840), (530, 840), (470, 900), (150, 900)], fill=(15, 38, 74, 230))
    for x in [140, 250, 360]:
        d.line((x, 820, x + 70, 690), fill=COLORS["gold"], width=8)
        d.line((x + 70, 690, x + 180, 720), fill=COLORS["gold"], width=8)
        d.line((x + 132, 705, x + 132, 765), fill=COLORS["gold"], width=4)

    # generic brands/signage
    for x, y, txt, col in [(650, 800, "BRAND", COLORS["pink"]), (1255, 820, "BANK", COLORS["cyan"]), (1500, 805, "LOGISTICS", COLORS["gold"])]:
        d.rounded_rectangle((x, y, x + 170, y + 54), radius=10, fill=col)
        d.text((x + 22, y + 15), txt, fill=COLORS["ink"], font=font(22, True))

    im.convert("RGB").save(OUT / "03_society_background_16x9.png", quality=95)


def make_real_world_players(players):
    bg = Image.open(OUT / "03_society_background_16x9.png").convert("RGBA")
    overlay = Image.new("RGBA", bg.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay, "RGBA")
    # impact network
    points = [(210, 770), (410, 620), (615, 755), (850, 610), (1055, 735),
              (1240, 570), (1455, 740), (1660, 615), (1510, 900), (980, 890)]
    for a, b in zip(points, points[1:]):
        draw_glow_line(d, [a, b], COLORS["cyan"], 5)
    for i, (p, xy) in enumerate(zip(players, points), 1):
        ring = [COLORS["cyan"], COLORS["gold"], COLORS["coral"], COLORS["blue"]][i % 4]
        icon = circular_icon(p, 112, ring, 8)
        overlay.alpha_composite(icon, (xy[0] - 56, xy[1] - 56))
    # subtle title-free "impact zone" rings
    for xy in points[::3]:
        d.ellipse((xy[0] - 92, xy[1] - 92, xy[0] + 92, xy[1] + 92), outline=(0, 231, 231, 85), width=5)
    bg.alpha_composite(overlay)
    bg.convert("RGB").save(OUT / "04_real_world_10_player_icons_on_society.png", quality=95)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    players = copy_player_icons()
    make_intelligence_head(players)
    make_data_icon()
    make_society_background()
    make_real_world_players(players)


if __name__ == "__main__":
    main()
