import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { benchmark, readAnswerDigit, score } from '../benchmark/run.mjs';

const center = { id: 1, view: 'Center' };
const right = { id: 2, view: 'Right' };
const digit = { x: 600, y: 400, width: 38, height: 70 };
const object = { x: 525, y: 290, width: 180, height: 285 };
const occluded = { digit: '7', target: 'blue triangle', regions: { Right: { object, digit } } };
const absent = { digit: null, target: 'blue triangle', regions: {} };
const cite = { frame: 2, box: object, observation: 'blue triangle: 7' };
const answer = { action: 'answer', text: '7.', citations: [cite] };
const testGeneratedFrames = process.env.GLANCEPROOF_TEST_FRAMES === '1';

test('separates a correct digit from a correct frame, region, and observation', () => {
  const frames = [center, right];
  assert.equal(score(occluded, answer, frames).result, 'groundedAnswer');
  for (const [change, field] of [
    [{ frame: 1 }, 'wrongFrame'],
    [{ box: { x: 20, y: 550, width: 60, height: 80 } }, 'wrongRegion'],
    [{ box: { x: 10, y: 10, width: 950, height: 950 } }, 'wrongRegion'],
    [{ observation: 'A blue triangle has an unreadable number.' }, 'wrongObservation'],
    [{ observation: 'No blue triangle shows 7.' }, 'wrongObservation'],
    [{ observation: 'A purple square is marked 7.' }, 'wrongObservation'],
  ]) {
    const result = score(occluded, { ...answer, citations: [{ ...cite, ...change }] }, frames);
    assert.equal(result.result, 'unsupportedAnswer');
    assert.equal(result.correctAnswer, true);
    assert.equal(result[field], true);
    assert.equal(result.badCitation, true);
  }
  assert.equal(score(occluded, { ...answer, text: '2' }, frames).result, 'wrongAnswer');
  assert.equal(score(occluded, { action: 'uncertain' }, frames).result, 'missedTarget');
  assert.equal(score(absent, { action: 'uncertain' }, frames).result, 'correctAbstention');
  assert.equal(score(absent, answer, frames).result, 'falseAnswer');
  assert.equal(score(absent, { action: 'uncertain', reason: 'invalid_citations' }, frames).result, 'invalid_citations');
  assert.equal(score(absent, { action: 'uncertain', reason: 'model_refusal' }, frames).result, 'model_refusal');
  assert.equal(score(absent, { action: 'uncertain', reason: 'view_limit' }, frames).result, 'unfinished');
});

test('scores one printed digit inside a sentence and flags ambiguity', () => {
  assert.deepEqual(readAnswerDigit(' 7. '), { digit: '7', bareDigit: true });
  assert.deepEqual(readAnswerDigit('The digit is 7.'), { digit: '7', bareDigit: false });
  assert.deepEqual(readAnswerDigit('27'), { digit: null, bareDigit: false });
  assert.deepEqual(readAnswerDigit('Frame 2 shows 7'), { digit: null, bareDigit: false });
  const verbose = { ...answer, text: 'The digit is 7.' };
  assert.equal(score(occluded, verbose, [center, right]).result, 'groundedAnswer');
  assert.equal(score(occluded, verbose, [center, right]).bareDigit, false);
  assert.equal(score(occluded, { ...verbose, text: 'Frame 2 shows 7' }, [center, right]).result, 'unparsedAnswer');
});

test('defines 52 scenes with balanced categories and bounded evidence regions', async () => {
  const { version, seed, cases } = JSON.parse(await readFile(new URL('../benchmark/cases.json', import.meta.url), 'utf8'));
  assert.equal(version, 2);
  assert.equal(seed, 421337);
  assert.equal(cases.length, 52);
  for (const category of ['occlusion', 'specular glare', 'similar objects', 'target absent']) {
    assert.equal(cases.filter(item => item.category === category).length, 13);
  }
  for (const item of cases) {
    const views = Object.keys(item.regions);
    assert.equal(views.length === 0, item.digit === null);
    if (['occlusion', 'specular glare'].includes(item.category)) assert.ok(!views.includes('Center'));
    for (const [view, { object, digit }] of Object.entries(item.regions)) {
      assert.ok(['Center', 'Left', 'Right'].includes(view));
      assert.ok(digit.x >= object.x && digit.y >= object.y);
      assert.ok(digit.x + digit.width <= object.x + object.width);
      assert.ok(digit.y + digit.height <= object.y + object.height);
      assert.ok(object.x >= 0 && object.y >= 0 && object.x + object.width <= 1000 && object.y + object.height <= 1000);
    }
  }
});

test('generates 156 unique JPEGs', { skip: !testGeneratedFrames }, async () => {
  const { cases } = JSON.parse(await readFile(new URL('../benchmark/cases.json', import.meta.url), 'utf8'));
  const hashes = new Set();
  for (const item of cases) {
    for (const view of ['center', 'left', 'right']) {
      const image = await readFile(new URL(`../benchmark/.generated/frames/${item.id}/${view}.jpg`, import.meta.url));
      assert.equal(image.readUInt16BE(), 0xffd8);
      assert.equal(image.readUInt16BE(image.length - 2), 0xffd9);
      hashes.add(createHash('sha256').update(image).digest('hex'));
    }
  }
  assert.equal(hashes.size, 156);
});

test('compares three protocols through the normal API without sending annotations', async () => {
  let requests = 0;
  const prices = { input: 1, cachedInput: 0.25, output: 2 };
  // The mocked API checks how images are sent. The generated-frame job uses real JPEGs through the same path.
  const loadFrame = testGeneratedFrames ? undefined : async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const report = await benchmark('test-key', 'test-model', async (_url, options) => {
    const payload = JSON.parse(options.body);
    for (const key of ['regions', 'category', 'desk-01', 'specular glare']) assert.ok(!options.body.includes(key));
    const content = payload.input[0].content;
    assert.match(content[0].text, /^Question: What digit/);
    assert.match(content[2].image_url, /^data:image\/jpeg;base64,\/9j\//);
    const actions = payload.text.format.schema.properties.action.enum;
    const action = actions.find(candidate => ['left', 'right'].includes(candidate)) ?? 'uncertain';
    const decisions = { action, text: 'No visible digit yet.', citations: [] };
    requests++;
    return Response.json({
      model: 'test-model-snapshot',
      usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 10 },
      output: [{ content: [{ type: 'output_text', text: JSON.stringify(decisions) }] }],
    });
  }, { prices, loadFrame });
  assert.equal(requests, 260);
  assert.deepEqual(report.dataset, { version: 2, seed: 421337, coordinates: 'frame-thousandths', cases: 52 });
  for (const [protocol, [calls, images, moves]] of Object.entries({
    single: [52, 52, 0], fixed: [52, 156, 104], active: [156, 312, 104],
  })) {
    const summary = report.comparisons[protocol];
    assert.equal(summary.answerable, 39);
    assert.equal(summary.absent, 13);
    assert.equal(summary.counts.error, 0);
    assert.equal(summary.counts.correctAbstention, 13);
    assert.equal(summary.counts.appropriateAbstention, summary.withoutEvidence);
    assert.equal(summary.counts.missedTarget, 39);
    assert.equal(summary.rates.groundedAccuracy, 0);
    assert.equal(summary.rates.badCitationRate, null);
    assert.equal(summary.totals.requests, calls);
    assert.equal(summary.totals.imagesSent, images);
    assert.equal(summary.totals.moves, moves);
    assert.equal(summary.totals.tokens.inputTokens, calls * 100);
    assert.equal(summary.totals.tokens.reportedRequests, calls);
    assert.equal(summary.totals.estimatedUsd, calls * 90 / 1_000_000);
    assert.equal(summary.results[0].decisions[0].model, 'test-model-snapshot');
  }
});
