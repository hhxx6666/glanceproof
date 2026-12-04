"""Regenerate the benchmark manifest and JPEG illustrations with Pillow 13.0.0."""

import json
from pathlib import Path
from random import Random

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).parent
WIDTH, HEIGHT = 640, 384
WORLD_WIDTH = 1120
VIEW_LEFT = {"Center": 240, "Left": 0, "Right": 480}
SEED = 421337
COLORS = {"blue": "#245585", "red": "#a32b38", "green": "#397046", "purple": "#64457f",
          "orange": "#aa5423", "black": "#272a2c"}
SHAPES = ("circle", "square", "triangle", "diamond")
CATEGORIES = ("occlusion", "specular glare", "similar objects", "target absent")
PER_CATEGORY = 13
SURFACES = [("#dbc7a7", "#baa482"), ("#c9d2d0", "#b2c2c0"), ("#ddd4ce", "#c5b8b1")]


def normalized(box, left_offset):
    x1, y1, x2, y2 = box

    def scale(pixels, span):
        return (pixels * 1000 + span // 2) // span

    return {
        "x": scale(x1 - left_offset, WIDTH),
        "y": scale(y1, HEIGHT),
        "width": scale(x2 - x1, WIDTH),
        "height": scale(y2 - y1, HEIGHT),
    }


def tile(draw, x, y, size, font, color, shape, digit):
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
    return box, digit_box


def obscure(draw, digit_box, left_offset, obstruction):
    left, top, right, bottom = digit_box
    left -= left_offset
    right -= left_offset
    if obstruction == "occlusion":
        draw.rounded_rectangle((left - 17, top - 15, right + 34, bottom + 12),
                               fill="#bd8c63", outline="#775939", width=3, radius=6)
    elif obstruction == "specular glare":
        draw.polygon([(left - 12, top - 13), (right + 44, top - 31),
                      (right + 13, bottom + 16), (left - 30, bottom + 29)], fill="#dfd9bf")
        draw.rounded_rectangle((left - 5, top - 5, right + 7, bottom + 7), fill="#fffdee", radius=8)


def distractors(target, rng):
    target_color, target_shape = target
    # A same-color tile and a same-shape tile provide plausible near matches.
    pairs = [
        (target_color, rng.choice([shape for shape in SHAPES if shape != target_shape])),
        (rng.choice([color for color in COLORS if color != target_color]), target_shape),
    ]
    other = [(color, shape) for color in COLORS for shape in SHAPES if (color, shape) != target]
    return pairs + rng.sample(other, k=2)


def render_scene(number, category, rng, font):
    scene_id = f"desk-{number:02d}"
    folder = ROOT / ".generated" / "frames" / scene_id
    folder.mkdir(parents=True, exist_ok=True)
    target = (rng.choice(tuple(COLORS)), rng.choice(SHAPES))
    digit = None if category == "target absent" else str(rng.randrange(10))
    group = (number - 1) // len(CATEGORIES)
    direction = -1 if (group + CATEGORIES.index(category)) % 2 == 0 else 1
    target_outside_center = category == "similar objects" and group % 3 != 0
    backdrop, grain = rng.choice(SURFACES)
    world = Image.new("RGB", (WORLD_WIDTH, HEIGHT), backdrop)
    draw = ImageDraw.Draw(world)
    for y in range(rng.randrange(24), HEIGHT, rng.randrange(23, 34)):
        draw.line((0, y, WORLD_WIDTH, y + 8), fill=grain)

    slots = [(142, 71), (510, 76), (957, 71), (554, 313)]
    pairs = distractors(target, rng)
    rng.shuffle(pairs)
    for (x, y), (color, shape) in zip(slots, pairs):
        tile(draw, x + rng.randrange(-10, 11), y + rng.randrange(-5, 6), rng.randrange(43, 56),
             font, color, shape, str(rng.randrange(10)))

    label_boxes = None
    if digit is not None:
        # Close to a crop boundary there is a visible fragment pointing toward the complete tile.
        offset = 351 if target_outside_center else 222
        x = WORLD_WIDTH // 2 + direction * offset + rng.randrange(-6, 7)
        label_boxes = tile(draw, x, 218 + rng.randrange(-9, 10), rng.randrange(55, 64),
                           font, *target, digit)

    evidence = {}
    for view, left in VIEW_LEFT.items():
        image = world.crop((left, 0, left + WIDTH, HEIGHT))
        if label_boxes is not None:
            box, glyph = label_boxes
            hidden = view == "Center" and category in ("occlusion", "specular glare")
            if hidden:
                obscure(ImageDraw.Draw(image), glyph, left, category)
            elif left <= box[0] and box[2] <= left + WIDTH:
                evidence[view] = {"object": normalized(box, left), "digit": normalized(glyph, left)}
        image.save(folder / f"{view.lower()}.jpg", quality=87, optimize=True, subsampling=0)

    return {"id": scene_id, "category": category, "target": " ".join(target), "digit": digit,
            "worldBoxes": dict(zip(("object", "digit"), label_boxes)) if label_boxes else None, "regions": evidence}


def main():
    rng = Random(SEED)
    font = ImageFont.load_default(size=42)
    cases = [
        render_scene(index + 1, CATEGORIES[index % len(CATEGORIES)], rng, font)
        for index in range(PER_CATEGORY * len(CATEGORIES))
    ]
    manifest = {"version": 3, "seed": SEED, "coordinates": "frame-thousandths",
                "scene": {"width": WORLD_WIDTH, "frameWidth": WIDTH, "frameHeight": HEIGHT, "viewLeft": VIEW_LEFT},
                "cases": cases}
    (ROOT / "cases.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
