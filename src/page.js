// Functions that run inside the web page. Chrome copies each one there on its own,
// so none of them can use anything defined outside itself.

/** Reads the text to check, and remembers where it came from so only that part gets marked. */
export async function readPage() {
  const MAX_CHARS = 30000;
  const onSite = (domain) => location.hostname === domain || location.hostname.endsWith('.' + domain);
  const wholePost = '[role="listitem"], [role="article"], article, .feed-shared-update-v2';

  /** The captions of each video inside an element, or "" for a video without any. Nothing is played. */
  const videosIn = (el) => Promise.all([...el.querySelectorAll('video')].filter((v) => v.getBoundingClientRect().width >= 200).slice(0, 3).map(async (video) => {
    const track = [...video.textTracks].find((t) => ['captions', 'subtitles'].includes(t.kind));
    if (!track) return '';
    const { mode } = track;
    if (mode === 'disabled') track.mode = 'hidden'; // makes the browser load them without showing them
    for (let i = 0; i < 20 && !track.cues?.length; i++) await new Promise((done) => setTimeout(done, 100));
    const lines = [...(track.cues || [])].map((cue) => cue.text.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim());
    track.mode = mode;
    return lines.filter((line, n) => line && line !== lines[n - 1]).join(' ').slice(0, 6000);
  }));

  const result = (type, text, scope, videos) => {
    globalThis.bsDetector = { scope, ranges: [] };
    text = text.trim();
    return { type, title: document.title, url: location.href, text: text.slice(0, MAX_CHARS), truncated: text.length > MAX_CHARS, videos };
  };

  const selection = getSelection();
  if (String(selection).trim()) {
    const range = selection.getRangeAt(0).cloneRange();
    const post = range.startContainer.parentElement.closest(wholePost);
    return result('selected text', String(selection), range, post ? (await videosIn(post)).map((captions) => ({ post: 1, captions })) : []);
  }

  // A feed never ends, so check every post that is on the screen now.
  const isFeed = document.querySelector('[role="feed"]') || (['linkedin.com', 'x.com', 'twitter.com', 'facebook.com', 'threads.com', 'reddit.com'].some(onSite)
    && !/^\/(pulse|jobs|learning)\//.test(location.pathname));
  if (isFeed) {
    const onScreen = (el) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && Math.min(box.bottom, innerHeight) - Math.max(box.top, 0) > Math.min(40, box.height / 2);
    };
    const outermost = (els) => els.filter((el) => !els.some((other) => other !== el && other.contains(el)));

    // How LinkedIn and X label a post's own text. A post counts as on screen even if only its picture is.
    const postText = '[data-testid="expandable-text-box"], .update-components-text, .feed-shared-text, article [lang][dir="auto"], [data-testid="tweetText"]';
    const comments = '[data-testid*="commentList"], .comments-comments-list, .comments-comment-list';
    const byPost = new Map(); // a post can hold two texts: its own, and one it quotes
    for (const el of outermost([...document.querySelectorAll(postText)])) {
      if (!el.innerText.trim() || el.closest(comments)) continue;
      let post = el.closest(wholePost) || el;
      while (post.parentElement?.closest(wholePost)) post = post.parentElement.closest(wholePost);
      if (onScreen(post)) byPost.set(post, [...(byPost.get(post) || []), el]);
    }
    // On the page of one X post, leave out the replies while that post is on the screen.
    const id = location.pathname.match(/\/status\/(\d+)/)?.[1];
    const main = id && [...byPost.keys()].find((post) => [...post.querySelectorAll('a[href]')].some((a) => new RegExp(`/status/${id}$`).test(a.pathname)));
    let posts = main ? [[main, byPost.get(main)]] : [...byPost];
    const areWholePosts = posts.length > 0;

    // On other sites, or if those names change, take every longer piece of text on the screen.
    if (!posts.length) {
      const lengths = new Map();
      const walker = document.createTreeWalker(document.querySelector('main, [role="main"]') || document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        let block = walker.currentNode.parentElement;
        if (block.closest('a, button, [role="button"], nav, aside, header, footer, script, style, noscript')) continue;
        while (block !== document.body && /^(inline|contents)/.test(getComputedStyle(block).display)) block = block.parentElement;
        lengths.set(block, (lengths.get(block) || 0) + walker.currentNode.data.trim().length);
      }
      posts = outermost([...lengths].filter(([block, length]) => length >= 60 && onScreen(block)).map(([block]) => block)).map((block) => [block, [block]]);
    }
    const withoutMore = (text) => text.trim().replace(/\s*(…|\.\.\.)\s*(see |show |read )?more$/i, '');
    const text = posts.map(([, texts]) => texts.map((el) => withoutMore(el.innerText)).join('\n\n')).join('\n\n---\n\n');
    const videos = (await Promise.all(posts.map(([post]) => videosIn(post)))).flatMap((found, i) => found.map((captions) => ({ post: i + 1, captions })));
    return { ...result('feed', text, posts.flatMap(([, texts]) => texts), videos), posts: posts.length, areWholePosts };
  }

  const root = document.querySelector('main, article, [role="main"]') || document.body;
  const blocks = 'p, h1, h2, h3, h4, li, blockquote, td';
  const junk = 'nav, footer, header, aside, #comments';
  const worthReading = (t) => t.length > 20 || /\d/.test(t); // skip buttons and labels, keep prices
  const parts = [...root.querySelectorAll(blocks)].filter((el) => (
    !el.closest(junk) && !el.parentElement.closest(blocks) && worthReading(el.innerText.trim())));
  const text = parts.map((el) => el.innerText.trim()).join('\n\n');
  // Some pages use no paragraph tags at all, so take everything instead.
  const videos = (await videosIn(root)).map((captions) => ({ post: 1, captions }));
  return text.length > 200 ? result('web page', text, parts, videos) : result('web page', root.innerText, [root], videos);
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

/** Scrolls to one marked item. Returns "shown", "folded" if it is behind a "more" button, or "gone". */
export function showMark(url, index) {
  const range = location.href === url && globalThis.bsDetector?.ranges[index];
  if (!range || !range.startContainer.isConnected) return 'gone';
  range.startContainer.parentElement.scrollIntoView({ block: 'center', behavior: 'smooth' });
  CSS.highlights.set('bs-focus', Object.assign(new Highlight(range), { priority: 1 }));
  const { scope } = globalThis.bsDetector;
  const post = Array.isArray(scope) && scope.find((el) => el.contains(range.startContainer));
  return post && range.getBoundingClientRect().top >= post.getBoundingClientRect().bottom ? 'folded' : 'shown';
}

export function clearMarks() {
  for (const name of ['open', 'ok', 'bs', 'focus']) CSS.highlights.delete(`bs-${name}`);
}

export const MARK_CSS = `
::highlight(bs-open) { background-color: #cfe0ff; color: #10244d; }
::highlight(bs-ok) { background-color: #b7ebc6; color: #10301b; }
::highlight(bs-bs) { background-color: #ffb8b0; color: #4a0f08; }
::highlight(bs-focus) { background-color: #111318; color: #ffffff; }`;
