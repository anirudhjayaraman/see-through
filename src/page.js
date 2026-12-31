// Functions that run inside the web page. Chrome copies each one there on its own,
// so none of them can use anything defined outside itself.

/** Reads the text to check, and remembers where it came from so only that part gets marked. */
export function readPage() {
  const MAX_CHARS = 30000;
  const onSite = (domain) => location.hostname === domain || location.hostname.endsWith('.' + domain);
  const result = (type, text, scope) => {
    globalThis.bsDetector = { scope, ranges: [] };
    text = text.trim();
    return { type, title: document.title, url: location.href, text: text.slice(0, MAX_CHARS), truncated: text.length > MAX_CHARS };
  };

  const selection = getSelection();
  if (String(selection).trim()) return result('selected text', String(selection), selection.getRangeAt(0).cloneRange());

  const posts = onSite('linkedin.com') ? '.feed-shared-update-v2__description-wrapper, .feed-shared-text, .update-components-text'
    : onSite('x.com') || onSite('twitter.com') ? '[data-testid="tweetText"]' : null;
  if (posts) {
    const all = [...document.querySelectorAll(posts)].filter((el) => el.innerText.trim());
    const onScreen = all.find((el) => {
      const box = el.getBoundingClientRect();
      return box.bottom > 0 && box.top < innerHeight;
    });
    const post = onScreen || all[0];
    if (post) return result('post', post.innerText, [post]);
  }

  const root = document.querySelector('main, article, [role="main"]') || document.body;
  const blocks = 'p, h1, h2, h3, h4, li, blockquote, td';
  const junk = 'nav, footer, header, aside, #comments';
  const worthReading = (t) => t.length > 20 || /\d/.test(t); // skip buttons and labels, keep prices
  const parts = [...root.querySelectorAll(blocks)].filter((el) => (
    !el.closest(junk) && !el.parentElement.closest(blocks) && worthReading(el.innerText.trim())));
  const text = parts.map((el) => el.innerText.trim()).join('\n\n');
  // Some pages use no paragraph tags at all, so take everything instead.
  return text.length > 200 ? result('web page', text, parts) : result('web page', root.innerText, [root]);
}

/**
 * Colours text on the page without changing the page's own content.
 * Each item has a mark ("bs", "ok" or "open") and either a quote, marked once, or a pattern, marked everywhere.
 * Returns whether each item was found.
 */
export function markPage(url, items) {
  if (location.href !== url) return items.map(() => false);
  const { scope } = (globalThis.bsDetector ??= { scope: [document.body], ranges: [] });

  const nodes = [];
  for (const root of Array.isArray(scope) ? scope : [scope.commonAncestorContainer]) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    // A selection inside one piece of text has that text itself as its root.
    for (let node = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement.closest('script, style, noscript') && (Array.isArray(scope) || scope.intersectsNode(node))) nodes.push(node);
    }
  }

  // One long string without spaces, so a quote can run across links, bold text and line breaks.
  const squash = (text) => text.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, '');
  let joined = '';
  const places = [];
  for (const node of nodes) {
    let offset = 0;
    for (const char of node.data) {
      const squashed = squash(char);
      for (let i = 0; i < squashed.length; i++) places.push([node, offset, offset + char.length]);
      joined += squashed;
      offset += char.length;
    }
  }
  const range = (startNode, start, endNode, end) => {
    const r = document.createRange();
    r.setStart(startNode, start);
    r.setEnd(endNode, end);
    return r;
  };
  const isVisible = (r) => r.getClientRects().length > 0;

  const findQuote = (quote) => {
    const target = squash(quote);
    for (let at = joined.indexOf(target); target && at >= 0; at = joined.indexOf(target, at + 1)) {
      const [first, last] = [places[at], places[at + target.length - 1]];
      const found = range(first[0], first[1], last[0], last[2]);
      if (isVisible(found)) return [found];
    }
    return [];
  };
  const findPattern = (pattern) => nodes.flatMap((node) => (
    [...node.data.matchAll(new RegExp(pattern, 'gi'))].map((m) => range(node, m.index, node, m.index + m[0].length)).filter(isVisible)));

  const found = items.map((item) => (item.quote ? findQuote(item.quote) : findPattern(item.pattern)));
  for (const mark of ['open', 'ok', 'bs']) {
    CSS.highlights.set(`bs-${mark}`, new Highlight(...found.filter((_, i) => items[i].mark === mark).flat()));
  }
  CSS.highlights.delete('bs-focus');
  globalThis.bsDetector.ranges = found.map((ranges) => ranges[0]);
  return found.map((ranges) => ranges.length > 0);
}

/** Scrolls to one marked item. Returns false if this is no longer the same page. */
export function showMark(url, index) {
  const range = location.href === url && globalThis.bsDetector?.ranges[index];
  if (!range || !range.startContainer.isConnected) return false;
  range.startContainer.parentElement.scrollIntoView({ block: 'center', behavior: 'smooth' });
  CSS.highlights.set('bs-focus', Object.assign(new Highlight(range), { priority: 1 }));
  return true;
}

export function clearMarks() {
  for (const name of ['open', 'ok', 'bs', 'focus']) CSS.highlights.delete(`bs-${name}`);
}

export const MARK_CSS = `
::highlight(bs-open) { background-color: #cfe0ff; color: #10244d; }
::highlight(bs-ok) { background-color: #b7ebc6; color: #10301b; }
::highlight(bs-bs) { background-color: #ffb8b0; color: #4a0f08; }
::highlight(bs-focus) { background-color: #111318; color: #ffffff; }`;
