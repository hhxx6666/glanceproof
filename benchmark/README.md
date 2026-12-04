# Blind tabletop benchmark

The dataset contains 52 synthetic tabletop scenes, with 13 scenes each for occlusion, specular glare, similar objects, and absent targets. The three views crop one shared layout, so the tiles keep their locations and printed digits as the view moves. The center image shows either the full target, part of a tile near the crop edge, or a tile whose digit is covered by a simulated obstruction or glare. Moving toward that tile reveals its digit. In absent-target scenes no view contains the requested color–shape pair.

The model receives the question, JPEGs, and captured view names through GlanceProof’s regular decision endpoint. The answer digit, supporting frame IDs, and bounding boxes stay in the evaluator. The illustrated scenes are a controlled test of visual evidence and view selection. Their results characterize this dataset. Webcam and physical glare performance require separate evaluation.

## Run the comparison

Generate the frames from the repository root with Python 3.10 or later. The dependency list is pinned to Pillow 13.0.0.

```sh
python -m pip install -r benchmark/requirements.txt
python benchmark/generate.py
```

With Node.js 22 or later, set `OPENAI_API_KEY` in the environment or the repository’s `.env`. For comparable published results, set `OPENAI_MODEL` to an exact Responses API model snapshot available to your account.

```sh
node benchmark/run.mjs --view-budget 2 --random-seed 38937 > benchmark-report.json
```

| Mode | Views and model requests |
| --- | --- |
| `single` | Center only, one request |
| `fixed` | Center, Left, and Right in that order, one request |
| `fixed-order` | Center first, then Left followed by Right when the model asks to move |
| `random` | Center first, then unvisited directions in seeded random order when the model asks to move |
| `active` | Center first, then the unvisited direction requested by the model |

The three sequential modes use the same prompt and stop when the model gives a final decision or reaches the shared view budget. Only the choice of direction differs. Each call receives all views already captured. The default budget of 2 permits one move, so direction matters. Set `--view-budget` to 1, 2, or 3. The random order derives from the case ID and `--random-seed` without reading labels. The single-frame and fixed three-frame modes retain their one-call setups.

All modes use the same image pool, questions, grader, automatic image detail, and 650 output-token budget per request. At budget 2, a full run can send up to 416 paid API requests. Use `--mode` with a mode name from the table to run one mode.

## Read the report

The report includes the dataset version and seed, shared view budget, random-order seed, requested model, and returned model per decision. It records outcomes and model responses per case, counts and rates per mode and category, mean views and requests, and usage totals. The repository includes scripted tests of the five protocols. A live benchmark report requires credentials and records the model’s actual decisions.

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

`cases.json` is the tracked answer key and includes the target boxes in scene coordinates and their projections into supported views. The generator draws the layouts from seed `421337` and places 156 JPEGs in the ignored `benchmark/.generated/frames/` directory. The benchmark checks the required files before making API requests.

`node --test` checks the answer key and exercises all five protocols against scripted API responses. To test with the generated images, set `GLANCEPROOF_TEST_FRAMES=1` before running `node --test`. CI also generates the images, verifies the tracked answer key, and exercises all five protocols with the generated frames.
