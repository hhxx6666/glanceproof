# Changelog

## 0.2.0

- Add a blind benchmark of 52 synthetic tabletop scenes — 13 each for occlusion, specular glare, similar objects and absent targets — with three views per scene and the answer key held in the evaluator.
- Compare four equal-budget view policies against the single-frame baseline: fixed three frames, fixed order, seeded random order and active selection. Reports record answers, abstentions, citation errors, mean views and requests, and token usage.
- Answers cite a frame plus a highlighted region. The server rejects a citation that names an uncaptured frame or a region outside it.
- Generate the 156 benchmark frames from seed `421337` instead of tracking them, and have CI regenerate them and check the answer key does not drift.

Node.js 22 or newer is required. The app has no package dependencies. Generating the benchmark frames needs Python 3.10 or newer and Pillow 13.0.0.
