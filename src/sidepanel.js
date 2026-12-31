import { MODELS, checkFacts, claimsSoFar, cost, findClaims } from './claude.js';
import { MARK_CSS, clearMarks, markPage, readPage, showMark } from './page.js';
import { hypePhrases } from './quick.js';
import { KINDS, RESULTS, headline, mark } from './schema.js';

const $ = (id) => document.getElementById(id);
const store = chrome.storage.local;
let running = null; // lets the button stop a check in progress

/** Builds an element. Text is always set as text, so a page or a model can't add HTML. */
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter(Boolean));
  return node;
}
const button = (className, label, onclick) => Object.assign(el('button', className, label), { type: 'button', onclick });
const show = (...children) => $('result').replaceChildren(...children.filter(Boolean));
function status(text, isError = false) {
  $('status').textContent = text;
  $('status').className = isError ? 'error' : '';
}

// ---- The page being checked ----

const activeTab = async () => ({ tabId: (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id });
const inPage = async (func, ...args) => (await chrome.scripting.executeScript({ target: await activeTab(), func, args }))[0].result;

async function getPage() {
  let page;
  try {
    await chrome.scripting.insertCSS({ target: await activeTab(), css: MARK_CSS });
    await inPage(clearMarks);
    page = await inPage(readPage);
  } catch {
    throw new Error("Can't read this page. Click the BS Detector icon in the toolbar while on it, then try again. Chrome's own pages can't be read.");
  }
  if (!page?.text) throw new Error("Couldn't find any text to check. Select the text you want, then try again.");
  return page;
}
/** If the user has moved to another page, the results still show in the panel, just without marks. */
const markItems = (page, items) => inPage(markPage, page.url, items).catch(() => {});

/** One line of the result. Clicking the quote scrolls the page to it. */
function card({ colour, label, text, why, url }, page, index) {
  const quote = page
    ? button('quote', `“${text}”`, async () => {
      const found = await inPage(showMark, page.url, index).catch(() => 'gone');
      if (found === 'folded') status('That part is folded. Click “more” on the post to see it.');
      else status(found === 'shown' ? '' : "Can't find that here. Has the page changed?", found !== 'shown');
    })
    : el('span', 'quote', `“${text}”`);
  const source = url && Object.assign(el('a', '', new URL(url).hostname.replace(/^www\./, '')), { href: url, target: '_blank', rel: 'noreferrer' });
  return el('div', `claim ${colour}`, el('span', 'label', label), quote, el('p', '', why), source);
}
const claimCard = (claim, page, index) => card({
  colour: mark(claim),
  label: claim.check ? RESULTS[claim.check.result] : KINDS[claim.kind],
  text: claim.quote, why: claim.check?.why || claim.why, url: claim.check?.url,
}, page, index);

const footer = (page, note) => el('div', 'claim',
  el('p', 'note', `${note}${page.truncated ? ' Only the first 30,000 characters were read.' : ''}`),
  button('plain', 'Clear marks', () => inPage(clearMarks).catch(() => {})));

/** Says how much of a feed was checked, and what was done about any video. */
function about({ posts, areWholePosts, videos }, readsCaptions) {
  const amount = posts && `Checked the ${!areWholePosts ? 'text' : posts === 1 ? 'post' : `${posts} posts`} on your screen. Scroll and check again for more.`;
  const video = videos.length > 0 && (readsCaptions && videos.some((v) => v.captions)
    ? 'It read the video captions, but did not watch the video.' : 'It did not watch the video.');
  return (amount || video) && el('p', 'note', [amount, video].filter(Boolean).join(' '));
}

// ---- The check ----

async function checkWithoutAI() {
  const page = await getPage();
  const phrases = hypePhrases(page.text);
  await markItems(page, phrases);
  show(
    el('p', 'headline', phrases.length ? `${phrases.length} hype ${phrases.length === 1 ? 'phrase' : 'phrases'}` : 'No hype phrases found'),
    about(page),
    ...phrases.map((p, i) => card({ colour: 'bs', label: 'Hype', text: p.text, why: `Plain English: ${p.plain}` }, page, i)),
    footer(page, 'Basic mode only looks for common hype phrases. It does not understand the text.'),
  );
}

async function checkWithClaude({ apiKey, model }, signal) {
  const page = await getPage();
  const options = {
    page, model, apiKey, signal,
    onRetry: () => status('That reply failed a check. Trying once more...'),
  };

  status('Finding claims...');
  show(about(page, true));
  const found = await findClaims({ ...options, onText: (text) => show(about(page, true), ...claimsSoFar(text).map((claim) => claimCard(claim))) });
  if (!found.ok) {
    show(...found.attempts.at(-1).errors.map((error) => el('p', 'note', error)));
    throw new Error('Claude’s reply failed the checks twice, so there is no result. Try again.');
  }

  const { claims } = found.data;
  const attempts = [...found.attempts];
  const showClaims = async () => {
    show(about(page, true), ...claims.map((claim, i) => claimCard(claim, page, i)));
    await markItems(page, claims.map((claim) => ({ quote: claim.quote, mark: mark(claim) })));
  };
  await showClaims();

  let problem = '';
  if (claims.some((claim) => claim.kind === 'fact')) {
    status('Checking facts on the web...');
    try {
      const facts = await checkFacts({ ...options, claims, onSearch: (query) => status(`Searching: ${query}`) });
      attempts.push(...facts.attempts);
      if (!facts.ok) throw new Error('Claude’s reply failed the checks twice.');
      for (const check of facts.data.checks) claims[check.claim - 1].check = check;
      await showClaims();
    } catch (error) {
      if (signal.aborted) throw error;
      problem = `The facts were not checked. ${error.message} `;
    }
  }

  $('result').prepend(el('p', 'headline', headline(claims)));
  $('result').append(footer(page, `${problem}${MODELS[model].name}, about $${cost(model, attempts).toFixed(3)}. It can be wrong, so open the source before you rely on it.`));
}

// ---- Button and settings ----

async function settings() {
  // A new name, so a Gemini key saved by the old version is never sent to Claude.
  const { claudeKey: apiKey = '', claudeModel } = await store.get(['claudeKey', 'claudeModel']);
  return { apiKey, model: MODELS[claudeModel] ? claudeModel : Object.keys(MODELS)[0] };
}
async function showSettings() {
  const { apiKey, model } = await settings();
  $('key').value = apiKey;
  $('model').value = model;
  $('mode').textContent = `${apiKey
    ? 'Sends the page text to Claude, which checks the claims and looks up the facts.'
    : 'Basic mode: finds hype phrases only.'} On a feed, it checks every post on your screen.`;
  $('add-key').hidden = Boolean(apiKey);
}
function openSettings(open) {
  $('settings').hidden = !open;
  $('settings-btn').setAttribute('aria-expanded', open);
  if (open) $('key').focus();
}

$('check').onclick = async () => {
  if (running) return running.abort();
  running = new AbortController();
  const { signal } = running;
  $('check').textContent = 'Stop';
  try {
    const saved = await settings();
    await (saved.apiKey ? checkWithClaude(saved, signal) : checkWithoutAI());
    status('');
  } catch (error) {
    status(signal.aborted ? 'Stopped.' : error.message, !signal.aborted);
  } finally {
    running = null;
    $('check').textContent = 'Check this page';
  }
};
$('add-key').onclick = () => openSettings(true);
$('settings-btn').onclick = () => openSettings($('settings').hidden);
$('settings').onsubmit = async (event) => {
  event.preventDefault();
  await store.set({ claudeKey: $('key').value.trim(), claudeModel: $('model').value });
  await showSettings();
  openSettings(false);
  show();
  status($('key').value ? 'Key saved. Now click Check this page.' : '');
};
$('model').append(...Object.entries(MODELS).map(([id, m]) => new Option(m.name, id)));
await showSettings();
