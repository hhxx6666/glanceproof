import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeServer } from '../server.mjs';

const moves = { left: 'Left', right: 'Right' };
const views = ['Center', 'Left', 'Right'];
const sequentialModes = ['fixed-order', 'random', 'active'];
const modes = ['single', 'fixed', ...sequentialModes];
const defaultViewBudget = 2;
const defaultRandomSeed = 38937;
const counters = [
  'correctAnswer', 'groundedAnswer', 'correctAbstention', 'appropriateAbstention', 'missedTarget', 'falseAnswer', 'wrongAnswer',
  'wrongFrame', 'wrongRegion', 'wrongObservation', 'badCitation', 'unparsedAnswer', 'unsupportedAnswer',
  'invalid_citations', 'model_refusal', 'incomplete_response', 'unfinished', 'error',
];
const rate = (numerator, denominator) => denominator ? numerator / denominator : null;

// Keep format drift separate from visual accuracy.
export function readAnswerDigit(text) {
  const tokens = String(text).split(/[^0-9]+/).filter(Boolean);
  if (tokens.length !== 1 || tokens[0].length !== 1) return { digit: null, bareDigit: false };
  return { digit: tokens[0], bareDigit: /^[0-9]\.?$/.test(String(text).trim()) };
}

function overlap(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return Math.max(0, width) * Math.max(0, height);
}

function supportsRegion(box, region) {
  return !!box && overlap(box, region.digit) >= 0.7 * region.digit.width * region.digit.height
    && overlap(box, region.object) >= 0.5 * box.width * box.height;
}

function supportsObservation(observation, caseInfo) {
  const words = observation?.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return words.join(' ') === `${caseInfo.target} ${caseInfo.digit}`;
}

export function score(caseInfo, decision, frames) {
  if (decision.reason) return { result: decision.reason === 'view_limit' ? 'unfinished' : decision.reason };
  if (decision.action === 'uncertain') return { result: caseInfo.digit === null ? 'correctAbstention' : 'missedTarget' };
  if (decision.action !== 'answer') return { result: 'unfinished' };
  const { digit, bareDigit } = readAnswerDigit(decision.text);
  const citations = decision.citations.map(citation => ({
    ...citation, region: caseInfo.regions[frames.find(frame => frame.id === citation.frame)?.view],
  }));
  const wrongFrame = !citations.length || citations.some(citation => !citation.region);
  const wrongRegion = citations.some(({ box, region }) => region && !supportsRegion(box, region));
  const wrongObservation = citations.some(({ observation, region }) => region && !supportsObservation(observation, caseInfo));
  const badCitation = wrongFrame || wrongRegion || wrongObservation;
  const notes = { wrongFrame, wrongRegion, wrongObservation, badCitation, bareDigit: digit === null ? null : bareDigit };
  if (caseInfo.digit === null) return { result: 'falseAnswer', ...notes };
  if (digit === null) return { result: 'unparsedAnswer', ...notes };
  if (digit !== caseInfo.digit) return { result: 'wrongAnswer', ...notes };
  return { result: badCitation ? 'unsupportedAnswer' : 'groundedAnswer', correctAnswer: true, ...notes };
}

const readFrame = (id, view) => readFile(new URL(`./.generated/frames/${id}/${view.toLowerCase()}.jpg`, import.meta.url));

async function loadFrames(cases, selectedModes, viewBudget) {
  const needsSides = selectedModes.includes('fixed') || (viewBudget > 1 && selectedModes.some(mode => sequentialModes.includes(mode)));
  const frameViews = needsSides ? views : ['Center'];
  const frames = new Map();
  try {
    for (const { id } of cases) {
      for (const view of frameViews) {
        const image = await readFrame(id, view);
        if (image.length < 4 || image.readUInt16BE() !== 0xffd8 || image.readUInt16BE(image.length - 2) !== 0xffd9) {
          throw new Error(`${id}/${view.toLowerCase()}.jpg is not a complete JPEG.`);
        }
        frames.set(`${id}/${view}`, image);
      }
    }
  } catch (error) {
    throw new Error('Benchmark frames are unavailable. Run python benchmark/generate.py. ' + error.message);
  }
  return (id, view) => frames.get(`${id}/${view}`);
}

function randomOrder(caseId, seed) {
  const digest = createHash('sha256').update(String(seed)).update('\0').update(caseId).digest();
  return (digest[0] & 1) === 0 ? ['Left', 'Right'] : ['Right', 'Left'];
}

export async function runCase(caseInfo, decide, mode, loadFrame = readFrame,
  { viewBudget = defaultViewBudget, randomSeed = defaultRandomSeed } = {}) {
  const started = performance.now();
  const frames = [];
  const decisions = [];
  let requests = 0;
  let imagesSent = 0;
  const question = `What digit is printed on the ${caseInfo.target}? Reply with one digit if clearly visible. Format the citation observation as “<color> <shape>: <digit>” using the visible tile. If you cannot establish the digit, seek another view if allowed or report uncertainty.`;

  async function capture(view) {
    const image = await loadFrame(caseInfo.id, view);
    frames.push({ id: frames.length + 1, view, image: 'data:image/jpeg;base64,' + image.toString('base64') });
  }

  async function examine(lastStep) {
    requests++;
    imagesSent += frames.length;
    const decision = await decide({ source: 'demo', question, frames, lastStep });
    decisions.push(decision);
    return decision;
  }

  let outcome;
  try {
    await capture('Center');
    if (mode === 'fixed') {
      await capture('Left');
      await capture('Right');
    }
    const budget = sequentialModes.includes(mode) ? viewBudget : frames.length;
    const order = mode === 'random' ? randomOrder(caseInfo.id, randomSeed) : ['Left', 'Right'];
    let decision = await examine(frames.length >= budget);
    while (frames.length < budget && moves[decision.action]) {
      // The same model decides whether to request another observation in each sequential protocol.
      const view = mode === 'active' ? moves[decision.action] : order[frames.length - 1];
      if (frames.some(frame => frame.view === view)) break;
      await capture(view);
      decision = await examine(frames.length >= budget);
    }
    outcome = score(caseInfo, decision, frames);
  } catch (error) {
    outcome = { result: 'error', error: error.message };
  }
  const evidenceAvailable = frames.some(frame => Object.hasOwn(caseInfo.regions, frame.view));
  return {
    id: caseInfo.id,
    category: caseInfo.category,
    answerable: caseInfo.digit !== null,
    evidenceAvailable,
    appropriateAbstention: !evidenceAvailable && ['correctAbstention', 'missedTarget'].includes(outcome.result),
    views: frames.map(frame => frame.view),
    requests,
    imagesSent,
    moves: Math.max(0, frames.length - 1),
    elapsedMs: Math.round(performance.now() - started),
    decisions,
    ...outcome,
  };
}

function summarize(results, prices) {
  const counts = Object.fromEntries(counters.map(key =>
    [key, results.filter(item => item.result === key || item[key] === true).length]));
  const answerable = results.filter(item => item.answerable).length;
  const absent = results.length - answerable;
  const withoutEvidence = results.filter(item => !item.evidenceAvailable).length;
  const answers = results.filter(item => item.decisions.at(-1)?.action === 'answer');
  const tokens = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reportedRequests: 0 };
  for (const { decisions } of results) {
    for (const { usage } of decisions) {
      if (!usage) continue;
      for (const key of ['inputTokens', 'cachedInputTokens', 'outputTokens']) tokens[key] += usage[key];
      tokens.reportedRequests++;
    }
  }
  const totals = Object.fromEntries(['requests', 'imagesSent', 'moves', 'elapsedMs'].map(key =>
    [key, results.reduce((sum, item) => sum + item[key], 0)]));
  const viewsCaptured = results.reduce((sum, item) => sum + item.views.length, 0);
  const estimatedUsd = prices && totals.requests === tokens.reportedRequests
    ? ((tokens.inputTokens - tokens.cachedInputTokens) * prices.input
      + tokens.cachedInputTokens * prices.cachedInput + tokens.outputTokens * prices.output) / 1_000_000
    : null;
  return {
    cases: results.length,
    answerable,
    absent,
    withoutEvidence,
    answers: answers.length,
    bareDigitAnswers: answers.filter(item => item.bareDigit === true).length,
    verboseAnswers: answers.filter(item => item.bareDigit === false).length,
    counts,
    rates: {
      answerAccuracy: rate(counts.correctAnswer, answerable),
      groundedAccuracy: rate(counts.groundedAnswer, answerable),
      abstentionRate: rate(counts.correctAbstention + counts.missedTarget, results.length),
      correctAbstentionRate: rate(counts.correctAbstention, absent),
      appropriateAbstentionRate: rate(counts.appropriateAbstention, withoutEvidence),
      badCitationRate: rate(counts.badCitation, answers.length),
    },
    means: {
      views: rate(viewsCaptured, results.length),
      requests: rate(totals.requests, results.length),
      imagesSent: rate(totals.imagesSent, results.length),
    },
    totals: { ...totals, views: viewsCaptured, tokens, estimatedUsd },
  };
}

export async function benchmark(apiKey, model, fetcher, options = {}) {
  const { modes: selectedModes = modes, prices = null,
    viewBudget = defaultViewBudget, randomSeed = defaultRandomSeed } = options;
  if (!Number.isInteger(viewBudget) || viewBudget < 1 || viewBudget > 3) {
    throw new Error('The sequential view budget must be 1, 2, or 3.');
  }
  if (!Number.isSafeInteger(randomSeed)) throw new Error('The random seed must be an integer.');
  const { cases, version, seed, coordinates } = JSON.parse(await readFile(new URL('./cases.json', import.meta.url), 'utf8'));
  const loadFrame = options.loadFrame ?? await loadFrames(cases, selectedModes, viewBudget);
  const server = makeServer({ apiKey, model, fetcher });
  const comparisons = {};
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const status = await (await fetch(base + '/api/status')).json();
    model = status.model;
    async function decide(payload) {
      const response = await fetch(base + '/api/decide', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      return body;
    }

    // Run each protocol on the same fixtures with no conversation carried across calls.
    for (const mode of selectedModes) {
      const results = [];
      for (const caseInfo of cases) results.push(await runCase(caseInfo, decide, mode, loadFrame,
        { viewBudget, randomSeed }));
      const categories = [...new Set(cases.map(item => item.category))];
      comparisons[mode] = {
        ...summarize(results, prices),
        byCategory: Object.fromEntries(categories.map(category =>
          [category, summarize(results.filter(item => item.category === category), prices)])),
        results,
      };
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  return {
    model, dataset: { version, seed, coordinates, cases: cases.length },
    protocol: { sequentialViewBudget: viewBudget, randomSeed },
    pricesPerMillionTokens: prices, comparisons,
  };
}

function settings() {
  const { values } = parseArgs({
    options: {
      mode: { type: 'string' },
      'view-budget': { type: 'string' },
      'random-seed': { type: 'string' },
      'input-usd-per-million': { type: 'string' },
      'cached-input-usd-per-million': { type: 'string' },
      'output-usd-per-million': { type: 'string' },
    },
  });
  if (values.mode !== undefined && !modes.includes(values.mode)) {
    throw new Error(`--mode must be one of ${modes.join(', ')}.`);
  }
  if (values['view-budget'] !== undefined && !/^[123]$/.test(values['view-budget'])) {
    throw new Error('--view-budget must be 1, 2, or 3.');
  }
  if (values['random-seed'] !== undefined && !/^-?\d+$/.test(values['random-seed'])) {
    throw new Error('--random-seed must be an integer.');
  }
  const rawPrices = [values['input-usd-per-million'], values['cached-input-usd-per-million'], values['output-usd-per-million']];
  const [input, cachedInput, output] = rawPrices.map(value => Number(value?.trim() || NaN));
  const configured = rawPrices.some(value => value !== undefined);
  if (configured && ![input, cachedInput, output].every(value => Number.isFinite(value) && value >= 0)) {
    throw new Error('Supply all three nonnegative token prices to estimate cost.');
  }
  return {
    modes: values.mode ? [values.mode] : modes,
    viewBudget: Number(values['view-budget'] ?? defaultViewBudget),
    randomSeed: Number(values['random-seed'] ?? defaultRandomSeed),
    prices: configured ? { input, cachedInput, output } : null,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    const options = settings();
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) throw new Error('Set OPENAI_API_KEY before running the blind benchmark.');
    const report = await benchmark(apiKey, process.env.OPENAI_MODEL?.trim() || undefined, undefined, options);
    console.log(JSON.stringify(report, null, 2));
    if (Object.values(report.comparisons).some(summary => summary.counts.error)) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
