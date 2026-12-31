// Used when there is no Claude key: finds common hype phrases on this computer, without AI.
const HYPE = {
  'game[- ]chang(?:ing|er)': 'new', 'revolutionary': 'new', 'revolutioni[sz](?:e|es|ing)': 'change',
  'cutting[- ]edge': 'recent', 'next[- ]gen(?:eration)?': 'newer', 'world[- ]class': 'good',
  'best[- ]in[- ]class': 'good', '(?:industry|market)[- ]leading': 'good, by their own account',
  'unprecedented': 'unusual', 'seamless(?:ly)?': 'easy', 'effortless(?:ly)?': 'easy', 'synerg(?:y|ies)': 'working together',
  'leverag(?:e|es|ing)': 'use', '(?:super|turbo)charg(?:e|es|ing)': 'improve', 'unlock(?:s|ing)?': 'get',
  'disrupt(?:s|ing|ive)?': 'compete with', 'paradigm shift': 'change', 'holistic': 'covering several things',
  'ai[- ](?:powered|driven)': 'uses some AI', 'proprietary': 'ours, not explained', 'thought leaders?': 'person who posts',
  '\\d+x': 'better, compared with something unnamed', 'trusted by': 'has some users',
  '(?:studies|research) shows?': 'which study?', 'experts (?:say|agree)': 'which experts?',
};

/** Finds each phrase, with the pattern that found it so the same words can be marked on the page. */
export function hypePhrases(text) {
  return Object.entries(HYPE).flatMap(([term, plain]) => {
    const pattern = `(?<![\\w-])${term}(?![\\w-])`;
    const found = text.match(new RegExp(pattern, 'i'));
    return found ? [{ mark: 'bs', text: found[0], plain, pattern }] : [];
  });
}
