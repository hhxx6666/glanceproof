"""Regenerate the benchmark manifest and JPEG illustrations with Pillow 13.0.0."""

import json
from pathlib import Path
from random import Random

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).parent
WIDTH, HEIGHT = 640, 384
SEED = 421337
COLORS = {"blue": "#245585", "red": "#a32b38", "green": "#397046", "purple": "#64457f",
          "orange": "#aa5423", "black": "#272a2c"}
SHAPES = ("circle", "square", "triangle", "diamond")
VIEWS = ("Center", "Left", "Right")
CATEGORIES = ("occlusion", "specular glare", "similar objects", "target absent")
PER_CATEGORY = 13
SURFACES = [("#dbc7a7", "#baa482"), ("#c9d2d0", "#b2c2c0"), ("#ddd4ce", "#c5b8b1")]


def normalized(box):
    x1, y1, x2, y2 = box
    return {
        "x": round(x1 * 1000 / WIDTH),
        "y": round(y1 * 1000 / HEIGHT),
        "width": round((x2 - x1) * 1000 / WIDTH),
        "height": round((y2 - y1) * 1000 / HEIGHT),
    }


def tile(draw, x, y, size, font, color, shape, digit, obstruction=None):
    box = (x - size, y - size, x + size, y + size)
    paint = {"fill": COLORS[color], "outline": "#f7ede2", "width": 3}
    if shape == "circle":
        draw.ellipse(box, **paint)
    elif shape == "square":
        draw.rounded_rectangle(box, radius=12, **paint)
    else:
        lower = y + size
        points = [(x, y - size), (x + size, lower), (x - size, lower)] if shape == "triangle" else [
            (x, y - size), (x + size, y), (x, lower), (x - size, y)
        ]
        draw.polygon(points, **paint)
    label = (x, y + size // 4 if shape == "triangle" else y)
    digit_box = draw.textbbox(label, digit, font=font, anchor="mm", stroke_width=1)
    draw.text(label, digit, fill="white", font=font, anchor="mm", stroke_width=1)
    left, top, right, bottom = digit_box
    if obstruction == "occlusion":
        draw.rounded_rectangle((left - 17, top - 15, right + 34, bottom + 12),
                               fill="#bd8c63", outline="#775939", width=3, radius=6)
    elif obstruction == "specular glare":
        draw.polygon([(left - 12, top - 13), (right + 44, top - 31),
                      (right + 13, bottom + 16), (left - 30, bottom + 29)], fill="#dfd9bf")
        draw.rounded_rectangle((left - 5, top - 5, right + 7, bottom + 7), fill="#fffdee", radius=8)
    return {"object": normalized(box), "digit": normalized(digit_box)}


def distractors(target, count, rng):
    target_color, target_shape = target
    # A same-color tile and a same-shape tile provide plausible near matches.
    pairs = [
        (target_color, rng.choice([shape for shape in SHAPES if shape != target_shape])),
        (rng.choice([color for color in COLORS if color != target_color]), target_shape),
    ]
    other = [(color, shape) for color in COLORS for shape in SHAPES if (color, shape) != target]
    return (pairs + rng.sample(other, k=1))[:count]


def render_scene(number, category, rng, font):
    scene_id = f"desk-{number:02d}"
    folder = ROOT / ".generated" / "frames" / scene_id
    folder.mkdir(parents=True, exist_ok=True)
    target = (rng.choice(tuple(COLORS)), rng.choice(SHAPES))
    digit = None if category == "target absent" else str(rng.randrange(10))
    reveal = VIEWS[1 + ((number // len(CATEGORIES)) % 2)]
    starting_reveal = category == "similar objects" and (number // len(CATEGORIES)) % 3 == 0
    backdrop, grain = rng.choice(SURFACES)
    evidence = {}

    for index, view in enumerate(VIEWS):
        image = Image.new("RGB", (WIDTH, HEIGHT), backdrop)
        draw = ImageDraw.Draw(image)
        for y in range(rng.randrange(24), HEIGHT, rng.randrange(23, 34)):
            draw.line((0, y, WIDTH, y + 15 * (index - 1)), fill=grain)
        is_clear = digit is not None and (view == reveal or (starting_reveal and view == "Center"))
        obstruction = category if view == "Center" and category in ("occlusion", "specular glare") else None
        count = 2 if is_clear or obstruction else rng.choice((2, 3))
        objects = [(pair, str(rng.randrange(10)), False) for pair in distractors(target, count, rng)]
        if is_clear or obstruction:
            objects.insert(rng.randrange(len(objects) + 1), (target, digit, True))
        rng.shuffle(objects)
        for slot, ((color, shape), printed, is_target) in enumerate(objects):
            x = 133 + 187 * slot + rng.randrange(-21, 22)
            y = 190 + rng.randrange(-74, 75)
            size = rng.randrange(51, 68)
            region = tile(draw, x, y, size, font, color, shape, printed, obstruction if is_target else None)
            if is_target and is_clear:
                evidence[view] = region
        image.save(folder / f"{view.lower()}.jpg", quality=87, optimize=True, subsampling=0)

    return {"id": scene_id, "category": category, "target": " ".join(target), "digit": digit, "regions": evidence}


def main():
    rng = Random(SEED)
    font = ImageFont.load_default(size=42)
    cases = [
        render_scene(index + 1, CATEGORIES[index % len(CATEGORIES)], rng, font)
        for index in range(PER_CATEGORY * len(CATEGORIES))
    ]
    manifest = {"version": 2, "seed": SEED, "coordinates": "frame-thousandths", "cases": cases}
    (ROOT / "cases.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
