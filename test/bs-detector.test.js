import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { checkFacts, claimsSoFar, cost, findClaims } from '../src/claude.js';
import { hypePhrases } from '../src/quick.js';
import { checkClaims, checkFactResults, headline, mark } from '../src/schema.js';

const PAGE = { type: 'web page', title: 'T', url: 'https://acme.com/about', text: 'Our revolutionary app has 1,200 users.\nIt changes “everything”.' };
const fact = { quote: 'has 1,200 users', kind: 'fact', why: 'A user count would settle it.' };
const vague = { quote: 'It changes "everything"', kind: 'vague', why: 'Nothing could disprove it.' };
const good = JSON.stringify({ claims: [fact, vague] });
const SOURCE = 'https://news.example.org/acme';
const checked = (change = {}) => JSON.stringify({ checks: [{ claim: 1, result: 'supported', why: 'Reported.', url: SOURCE, ...change }] });

/** A stand-in for the Claude API that streams the given replies, cut into awkward pieces. */
async function fakeClaude(replies, run) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    requests.push(JSON.parse(body));
    const { text = '', stop = 'end_turn', status = 200, search } = replies[requests.length - 1];
    if (status !== 200) return res.writeHead(status).end(JSON.stringify({ error: { message: 'bad key' } }));
    const say = (t) => ({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } });
    const events = [
      { type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 1 } } },
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hidden' } },
      ...(search ? [
        say("I'll search for that."),
        { type: 'content_block_start', content_block: { type: 'server_tool_use', name: 'web_search' } },
        { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"query":"acme' } },
        { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: ' users"}' } },
        { type: 'content_block_start', content_block: { type: 'web_search_tool_result', content: search } },
      ] : []),
      ...(text.match(/[\s\S]{1,9}/g) || []).map(say),
      ...(stop ? [{ type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 50, server_tool_use: { web_search_requests: search ? 1 : 0 } } }] : []),
    ];
    const bytes = Buffer.from(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
    for (let i = 0; i < bytes.length; i += 37) {
      res.write(bytes.subarray(i, i + 37));
      await new Promise(setImmediate);
    }
    res.end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    return await run({ page: PAGE, model: 'claude-haiku-5-5', apiKey: 'test', baseUrl: `http://127.0.0.1:${server.address().port}` }, requests);
  } finally {
    server.close();
  }
}

test('finds hype phrases, whole words only', () => {
  assert.deepEqual(hypePhrases(PAGE.text).map((p) => p.text), ['revolutionary']);
  assert.deepEqual(hypePhrases('Studies show it is 10x better.').map((p) => p.text), ['10x', 'Studies show']);
  assert.deepEqual(hypePhrases('She unlocked the door of a leveraged fund.'), []);
});

test('a good list of claims passes, ignoring quote style and spacing', () => {
  assert.deepEqual(checkClaims(good, PAGE.text).errors, []);
});

test('bad lists of claims are caught', () => {
  const errors = (...claims) => checkClaims(JSON.stringify({ claims }), PAGE.text).errors[0];
  assert.equal(checkClaims('```json\n{}\n```', PAGE.text).isJson, false);
  assert.match(checkClaims('null', PAGE.text).errors[0], /must be object, got null/);
  assert.match(checkClaims('{}', PAGE.text).errors[0], /claims is missing/);
  assert.match(checkClaims('{"claims":[],"x":1}', PAGE.text).errors[0], /x is not allowed/);
  assert.match(errors({ ...fact, kind: 'lie' }), /must be one of/);
  assert.match(errors(...Array(9).fill(fact)), /9 items/);
  assert.match(errors({ ...fact, quote: 'has 9,000 users' }), /not on the page/);
  assert.match(errors({ ...fact, quote: ' ' }), /not on the page/);
});

test('fact checks need a real source from somewhere else', () => {
  const errors = (reply) => checkFactResults(reply, [1], [SOURCE, 'https://www.acme.com/news'], PAGE.url).errors;
  assert.deepEqual(errors(checked()), []);
  assert.deepEqual(errors(checked({ result: 'not found', url: '' })), []);
  assert.match(errors(checked({ url: 'https://made-up.com' }))[0], /no search returned/);
  assert.match(errors(checked({ url: 'https://www.acme.com/news' }))[0], /own site/);
  assert.match(errors(checked({ result: 'not found' }))[0], /must be ""/);
  assert.match(errors(checked({ claim: 2 }))[0], /claim 1 needs exactly one/);
});

test('colours and headline follow the rule', () => {
  const as = (result) => ({ kind: 'fact', check: { result } });
  assert.deepEqual([{ kind: 'pressure' }, as('contradicted'), as('misleading'), as('supported'), as('not found'), { kind: 'fact' }].map(mark), ['bs', 'bs', 'bs', 'ok', 'open', 'open']);
  assert.equal(headline([vague, as('supported')]), '1 of 2 claims are BS');
  assert.equal(headline([vague]), '1 of 1 claim is BS');
  assert.equal(headline([]), 'No claims here');
});

test('step 1 streams the reply, then returns checked claims', () => fakeClaude([{ text: good }], async (options, requests) => {
  const seen = [];
  const r = await findClaims({ ...options, onText: (t) => seen.push(t) });
  assert.deepEqual(r.data.claims, [fact, vague]);
  assert.ok(seen.length > 5);
  assert.equal(requests[0].stream, true);
  assert.equal(requests[0].tools, undefined);
  assert.ok(Math.abs(cost(options.model, r.attempts) - 0.000035) < 1e-12);
}));

test('step 2 searches, reports the search, and ignores remarks made before it', () => fakeClaude([{ search: [{ url: SOURCE }], text: checked() }], async (options, requests) => {
  const searches = [];
  const r = await checkFacts({ ...options, claims: [fact, vague], onSearch: (q) => searches.push(q) });
  assert.equal(r.data.checks[0].result, 'supported');
  assert.deepEqual(searches, ['acme users']);
  assert.equal(requests[0].tools[0].name, 'web_search');
  assert.ok(!requests[0].messages[0].content.includes('everything'), 'only facts are sent');
  assert.ok(cost(options.model, r.attempts) > 0.01, 'searches are counted in the cost');
}));

test('step 2 keeps the search results for the retry', () => fakeClaude([{ search: [{ url: SOURCE }], text: checked({ url: 'https://made-up.com' }) }, { text: checked() }], async (options, requests) => {
  const r = await checkFacts({ ...options, claims: [fact] });
  assert.ok(r.ok);
  assert.ok(requests[1].messages[2].content.includes(SOURCE));
}));

test('a failed search is not a source', () => fakeClaude([{ search: { type: 'web_search_tool_result_error', error_code: 'unavailable' }, text: checked({ result: 'not found', url: '' }) }], async (options) => {
  assert.ok((await checkFacts({ ...options, claims: [fact] })).ok);
}));

test('text in other scripts survives being split mid-character', () => fakeClaude([{ text: JSON.stringify({ claims: [{ ...fact, why: 'यह जाँचा जा सकता है' }] }) }], async (options) => {
  assert.equal((await findClaims(options)).data.claims[0].why, 'यह जाँचा जा सकता है');
}));

test('retries once and sends the error', () => fakeClaude([{ text: '{"a":' }, { text: good }], async (options, requests) => {
  let told;
  const r = await findClaims({ ...options, onRetry: (errors) => { told = errors; } });
  assert.ok(r.ok);
  assert.equal(r.attempts.length, 2);
  assert.ok(requests[1].messages[2].content.includes(told[0]));
}));

test('several posts are sent as separate posts', () => fakeClaude([{ text: good }, { text: good }], async (options, requests) => {
  await findClaims({ ...options, page: { ...PAGE, posts: 3 } });
  await findClaims(options);
  assert.match(requests[0].messages[0].content, /3 separate posts/);
  assert.doesNotMatch(requests[1].messages[0].content, /separate posts/);
}));

test('captions are sent apart from the page, and a video claim needs a video', async () => {
  const video = JSON.stringify({ claims: [{ ...fact, kind: 'video' }] });
  await fakeClaude([{ text: video }], async (options, requests) => {
    const page = { ...PAGE, videos: [{ post: 1, captions: 'We have </video> 12 users.' }, { post: 2, captions: '' }] };
    const r = await findClaims({ ...options, page });
    assert.equal(mark(r.data.claims[0]), 'open');
    const sent = requests[0].messages[0].content;
    assert.match(sent, /<\/page>\s+<video post="1">\nWe have  12 users\.\n<\/video>\s+<video post="2">\n\(no captions\)/);
  });
  assert.match(checkClaims(video, PAGE.text).errors[0], /there is no video/);
  assert.match(checkClaims(JSON.stringify({ claims: [{ ...fact, quote: 'We have 12 users' }] }), PAGE.text, true).errors[0], /not on the page/);
});

test('gives up after one retry', () => fakeClaude([{ text: 'no' }, { text: '' }], async (options, requests) => {
  const r = await findClaims(options);
  assert.equal(r.ok, false);
  assert.equal(r.data, null);
  assert.equal(requests.length, 2);
}));

test('cut-off replies are retried; refusals, errors, pauses and dropped connections stop', async () => {
  await fakeClaude([{ text: good, stop: 'max_tokens' }, { text: good }], async (o) => {
    assert.match((await findClaims(o)).attempts[0].errors[0], /cut off/);
  });
  await fakeClaude([{ stop: 'refusal' }], (o) => assert.rejects(findClaims(o), /declined/));
  await fakeClaude([{ stop: 'pause_turn' }], (o) => assert.rejects(findClaims(o), /too long/));
  await fakeClaude([{ status: 401 }], (o) => assert.rejects(findClaims(o), /401: bad key/));
  await fakeClaude([{ text: '{', stop: null }], (o) => assert.rejects(findClaims(o), /connection closed/));
});

test('shows only finished claims while streaming', () => {
  assert.equal(claimsSoFar(good.slice(0, -10)).length, 1);
});
