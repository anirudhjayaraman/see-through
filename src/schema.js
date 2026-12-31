// What Claude must return at each step, and the checks every reply has to pass before it is used.

// The labels shown for each kind of claim, and for each result of a fact check.
export const KINDS = {
  fact: "Can't tell",
  vague: 'Too vague',
  'no proof': 'No proof',
  pressure: 'Pressure',
  video: "Can't tell",
};
export const RESULTS = {
  supported: 'Holds up',
  contradicted: 'Wrong',
  misleading: 'Misleading',
  'not found': "Can't tell",
};

const text = (maxLength) => ({ type: 'string', maxLength });
const object = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });

export const CLAIMS_SCHEMA = object({
  claims: { type: 'array', maxItems: 8, items: object({ quote: text(400), kind: { type: 'string', enum: Object.keys(KINDS) }, why: text(300) }) },
});
export const FACTS_SCHEMA = object({
  checks: { type: 'array', maxItems: 8, items: object({ claim: { type: 'number' }, result: { type: 'string', enum: Object.keys(RESULTS) }, why: text(400), url: text(2000) }) },
});

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/** Checks a value against the parts of JSON Schema used above. Returns a list of problems. */
export function schemaErrors(value, schema, path = 'reply') {
  const got = typeOf(value);
  if (got !== schema.type) return [`${path} must be ${schema.type}, got ${got}`];
  const errors = [];
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path} must be one of ${schema.enum.join(', ')}, got "${value}"`);
  if (schema.maxLength && value.length > schema.maxLength) errors.push(`${path} is ${value.length} characters, the limit is ${schema.maxLength}`);
  if (got === 'array') {
    if (value.length > schema.maxItems) errors.push(`${path} has ${value.length} items, the limit is ${schema.maxItems}`);
    value.forEach((item, i) => errors.push(...schemaErrors(item, schema.items, `${path}[${i}]`)));
  }
  if (got === 'object') {
    for (const key of schema.required) if (!Object.hasOwn(value, key)) errors.push(`${path}.${key} is missing`);
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(schema.properties, key)) errors.push(...schemaErrors(item, schema.properties[key], `${path}.${key}`));
      else errors.push(`${path}.${key} is not allowed`);
    }
  }
  return errors;
}

/** Parses a complete reply, checks its shape, then runs the extra checks only if the shape is right. */
function check(reply, schema, extra) {
  let data;
  try {
    data = JSON.parse(reply);
  } catch (error) {
    return { errors: [`Not valid JSON: ${error.message}`], isJson: false };
  }
  const errors = schemaErrors(data, schema);
  return { data, errors: errors.length ? errors : extra(data), isJson: true };
}

// Ignore differences in spacing, case and quote style, but not in wording.
const squash = (s) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, '');

/** Step 1: every quote must really be on the page, and only a page with a video can have claims that rest on one. */
export function checkClaims(reply, pageText, hasVideo = false) {
  const page = squash(pageText);
  return check(reply, CLAIMS_SCHEMA, ({ claims }) => claims.flatMap(({ quote, kind }, i) => [
    ...(squash(quote) && page.includes(squash(quote)) ? [] : [`reply.claims[${i}].quote is not on the page word for word: "${quote}"`]),
    ...(kind === 'video' && !hasVideo ? [`reply.claims[${i}].kind is "video", but there is no video`] : []),
  ]));
}

/** Step 2: every fact gets one result, and every source is a page the search really returned. */
export function checkFactResults(reply, numbers, foundUrls, pageUrl) {
  const host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; } };
  return check(reply, FACTS_SCHEMA, ({ checks }) => {
    const errors = numbers.filter((n) => checks.filter((c) => c.claim === n).length !== 1).map((n) => `claim ${n} needs exactly one result`);
    for (const { claim, result, url } of checks) {
      if (!numbers.includes(claim)) errors.push(`claim ${claim} was not asked about`);
      if (result === 'not found') {
        if (url) errors.push(`claim ${claim} is "not found", so its url must be ""`);
      } else if (!foundUrls.includes(url)) errors.push(`claim ${claim} has a url that no search returned: "${url}"`);
      else if (host(url) === host(pageUrl)) errors.push(`claim ${claim} uses the page's own site as its source`);
    }
    return errors;
  });
}

/** The colour of a claim: "bs", "ok" (it holds up) or "open" (can't tell). */
export function mark({ kind, check: result }) {
  if (kind === 'video') return 'open';
  if (kind !== 'fact') return 'bs';
  return { supported: 'ok', contradicted: 'bs', misleading: 'bs' }[result?.result] || 'open';
}

/** Counted here, not by the model. */
export function headline(claims) {
  if (!claims.length) return 'No claims here';
  const bs = claims.filter((claim) => mark(claim) === 'bs').length;
  return `${bs} of ${claims.length} ${claims.length === 1 ? 'claim is' : 'claims are'} BS`;
}
