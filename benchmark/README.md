# Blind tabletop benchmark

The dataset contains 52 held-out synthetic tabletop scenes, with 13 scenes each for occlusion, specular glare, similar objects, and absent targets. Each scene has three JPEG views. An opaque obstruction or simulated glare can hide a digit in the starting view. Similar-object scenes include matching colors and shapes as distractors. In absent-target scenes no view contains the requested color–shape pair.

The model receives the question, JPEGs, and captured view names through GlanceProof’s regular decision endpoint. The answer digit, supporting frame IDs, and bounding boxes stay in the evaluator. The illustrated scenes are a controlled test of visual evidence and view selection. Their results characterize this dataset. Webcam and physical glare performance require separate evaluation.

## Run the comparison

Generate the frames from the repository root with Python 3.10 or later. The dependency list is pinned to Pillow 13.0.0.

```sh
python -m pip install -r benchmark/requirements.txt
python benchmark/generate.py
```

With Node.js 22 or later, set `OPENAI_API_KEY` in the environment or the repository’s `.env`. Set `OPENAI_MODEL` to compare a specific Responses API model or snapshot.

```sh
node benchmark/run.mjs > benchmark-report.json
```

| Mode | Views and model requests |
| --- | --- |
| `single` | Center only, one request |
| `fixed` | Center, Left, and Right in that order, one request |
| `active` | Center first, up to two distinct requested views and three requests. Each request includes the accumulated views. |

All modes use the same image pool, questions, grader, automatic image detail, and 650 output-token budget per request. The full run can send up to 260 paid API requests. Use `--mode single`, `--mode fixed`, or `--mode active` to run one mode.

## Read the report

The report includes the dataset version, seed, requested model, and returned model per decision. It includes results and aggregates per mode and category, with movement and usage totals.

| Metric | How it is scored |
| --- | --- |
| Answer accuracy | Correct digit divided by answerable cases (39 overall). One digit within a sentence is accepted and flagged as verbose. Multiple or missing numbers are unparsed. |
| Grounded accuracy | Correct digit and every citation passes the frame, region, and observation checks, divided by answerable cases. |
| Correct abstention | The model reports uncertainty on an absent target, divided by absent-target cases (13). Uncertainty on an answerable case remains a missed target, including when the chosen mode never captures the supporting view. |
| Appropriate abstention for the captured views | The model reports uncertainty when the views it actually captured contain no labeled evidence, divided by cases with no evidence in their captured views. |
| Bad citation rate | Answers with at least one wrong frame, wrong region, or wrong observation, divided by returned answers. Error categories can overlap and are also reported individually. |
| Action cost | Views captured, moves executed, requests made, images sent including repeats, elapsed time, and API-reported tokens including cached input tokens. |

A frame must show the requested digit. A cited box must cover at least 70% of the annotated glyph rectangle, with at least half of the cited area within the annotated tile rectangle. The citation observation must carry exactly the target color, shape, and digit in the requested order. Punctuation and case are ignored. The manifest uses integer thousandths of the full frame, measured from the top-left.

Invalid citations, model refusals, incomplete responses, disallowed moves, and API errors each have separate outcomes. These events do not contribute to correct abstention. A rate with no denominator is `null`.

Monetary cost is optional. Supply your model’s input, cached input, and output USD prices per million tokens via `--input-usd-per-million`, `--cached-input-usd-per-million`, and `--output-usd-per-million`. The estimate is `null` if prices or usage for a request are missing.

## Reproduce the fixtures

`cases.json` is the tracked answer key. The generator draws the scenes and their evidence regions from seed `421337` and places 156 JPEGs in the ignored `benchmark/.generated/frames/` directory. The benchmark checks the required files before making API requests.

`node --test` checks the answer key and exercises all three protocols against scripted API responses. To test with the generated images, set `GLANCEPROOF_TEST_FRAMES=1` before running `node --test`. CI also generates the images, verifies the tracked answer key, and exercises all three protocols with the generated frames.
