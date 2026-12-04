import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { makeServer } from '../server.mjs';
import { TASKS, VIEWS, offlineDecision, visible } from '../public/desk.mjs';

test('the tabletop reaches every target and cites a view where the target is visible', () => {
  for (const task of TASKS) {
    const frames = [{ id: 1, pose: VIEWS[1] }];
    const visited = new Set([VIEWS[1]]);
    assert.equal(visible(frames[0].pose, task), false);
    let decision = offlineDecision(task, frames);
    while (decision.action === 'left' || decision.action === 'right') {
      const pose = decision.action === 'left' ? VIEWS[0] : VIEWS[2];
      assert.ok(!visited.has(pose));
      visited.add(pose);
      frames.push({ id: frames.length + 1, pose });
      decision = offlineDecision(task, frames);
    }
    assert.equal(decision.action, 'answer');
    assert.ok(visible(frames[decision.evidence[0] - 1].pose, task));
    assert.deepEqual(decision.evidence, [task.id === 'key' ? 2 : 3]);
  }
});

async function local(t, options) {
  const server = makeServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

const sample = {
  source: 'camera', question: 'Where is the red mug?', lastStep: false,
  frames: [{ id: 1, view: 'Webcam', image: 'data:image/jpeg;base64,AAAA' }],
};

function send(url, payload, headers = {}) {
  return fetch(`${url}/api/decide`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload),
  });
}

test('serves the offline app even without an API key', async t => {
  const url = await local(t);
  assert.equal((await (await fetch(`${url}/api/status`)).json()).gpt, false);
  assert.match(await (await fetch(url)).text(), /Look before you answer/);
  assert.equal((await send(url, sample)).status, 503);
});

test('passes captured frames to the Responses API and validates returned citations', async t => {
  const calls = [];
  const cite = { frame: 2, box: { x: 440, y: 170, width: 260, height: 440 }, observation: 'A red mug is beside a notebook.' };
  const decisions = [
    { action: 'left', text: 'Move left to see the rest of the desk.', citations: [] },
    { action: 'answer', text: 'The red mug is beside the notebook.', citations: [cite] },
    { action: 'answer', text: 'The red mug is beside the notebook.', citations: [{ ...cite, frame: 3 }] },
    { action: 'answer', text: 'The red mug is beside the notebook.', citations: [{ ...cite, box: { ...cite.box, x: 900 } }] },
    { action: 'answer', text: 'The red mug is beside the notebook.', citations: [{ ...cite, observation: sample.question }] },
    { action: 'answer', text: 'The red mug is beside the notebook.', citations: [] },
    { action: 'left', text: 'Move left.', citations: [] },
  ];
  const url = await local(t, {
    apiKey: 'test-key',
    fetcher: async (endpoint, init) => {
      assert.equal(endpoint, 'https://api.openai.com/v1/responses');
      calls.push(JSON.parse(init.body));
      return Response.json({ output: [{ type: 'message', content: [
        { type: 'output_text', text: JSON.stringify(decisions.shift()) },
      ] }] });
    },
  });
  assert.equal((await send(url, sample, { Origin: 'https://example.com' })).status, 403);
  assert.equal((await send(url, { ...sample, frames: [] })).status, 400);
  const duplicate = {
    ...sample, source: 'demo',
    frames: [1, 2].map(id => ({ id, view: 'Center', image: sample.frames[0].image })),
  };
  assert.equal((await send(url, duplicate)).status, 400);
  const tooMany = Array.from({ length: 5 }, (_, index) => ({ ...sample.frames[0], id: index + 1 }));
  assert.equal((await send(url, { ...sample, frames: tooMany })).status, 400);
  assert.equal((await (await send(url, sample)).json()).action, 'left');
  const followup = { ...sample, frames: [...sample.frames, { ...sample.frames[0], id: 2 }] };
  const answer = await (await send(url, followup)).json();
  assert.deepEqual(answer.evidence, [2]);
  assert.deepEqual(answer.citations, [cite]);
  for (let i = 0; i < 4; i++) {
    const invalid = await (await send(url, followup)).json();
    assert.equal(invalid.action, 'uncertain');
    assert.equal(invalid.reason, 'invalid_citations');
    assert.equal(invalid.evidence.length, 0);
    assert.doesNotMatch(invalid.text, /red mug/);
  }
  const atLimit = await (await send(url, { ...followup, lastStep: true })).json();
  assert.equal(atLimit.action, 'uncertain');
  assert.equal(atLimit.reason, 'view_limit');
  assert.equal(calls[1].store, false);
  assert.equal(calls[1].input[0].content.filter(item => item.type === 'input_image').length, 2);
  assert.deepEqual(calls[1].text.format.schema.properties.citations.items.properties.frame.enum, [1, 2]);
  assert.deepEqual(calls.at(-1).text.format.schema.properties.action.enum, ['answer', 'uncertain']);
});

test('distinguishes a model refusal or incomplete analysis from insufficient visual evidence', async t => {
  const responses = [
    { output: [{ content: [{ type: 'refusal', refusal: 'Internal message.' }] }] },
    { status: 'incomplete', output: [] },
  ];
  const url = await local(t, { apiKey: 'test-key', fetcher: async () => Response.json(responses.shift()) });
  for (const reason of ['model_refusal', 'incomplete_response']) {
    const response = await (await send(url, sample)).json();
    assert.equal(response.action, 'uncertain');
    assert.equal(response.reason, reason);
    assert.deepEqual(response.citations, []);
  }
});
