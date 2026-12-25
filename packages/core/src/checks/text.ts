/**
 * Text normalisation for phrase matching and the verbatim-quote check.
 * lowercase, NFKC, curly quotes to straight, punctuation (except apostrophes) to spaces, collapsed spaces.
 * `normalizeWithMap` also returns, for each normalised character, the index of the original character,
 * so a match can be quoted from the original text.
 */
export function normalizeWithMap(text: string): { norm: string; map: number[] } {
  let norm = '';
  const map: number[] = [];
  let lastSpace = true;
  for (let i = 0; i < text.length; i++) {
    let chunk = text[i]!;
    // keep surrogate pairs together
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      chunk += text[i + 1]!;
    }
    const start = i;
    i += chunk.length - 1;
    for (let ch of chunk.normalize('NFKC').toLowerCase()) {
      if (ch === '\u2019' || ch === '\u2018' || ch === '`') ch = "'";
      const isWord = /[\p{L}\p{N}']/u.test(ch);
      if (isWord) {
        norm += ch;
        map.push(start);
        lastSpace = false;
      } else if (!lastSpace) {
        norm += ' ';
        map.push(start);
        lastSpace = true;
      }
    }
  }
  if (norm.endsWith(' ')) {
    norm = norm.slice(0, -1);
    map.pop();
  }
  return { norm, map };
}

export const normalize = (text: string): string => normalizeWithMap(text).norm;

/** Phrase lists are fixed, so each phrase is normalized once, not once per turn (security review: 600k-turn files). */
const phraseCache = new Map<string, string>();
const normPhrase = (p: string): string => {
  let n = phraseCache.get(p);
  if (n === undefined) {
    n = normalize(p);
    if (phraseCache.size < 10_000) phraseCache.set(p, n);
  }
  return n;
};

/** Whole-word phrase search; returns the original-text span of the first match. */
export function findPhrase(text: string, phrases: string[]): { phrase: string; start: number; end: number } | null {
  const { norm, map } = normalizeWithMap(text);
  const padded = ` ${norm} `;
  let best: { phrase: string; start: number; end: number } | null = null;
  for (const p of phrases) {
    const np = normPhrase(p);
    if (!np) continue;
    const at = padded.indexOf(` ${np} `);
    if (at < 0) continue;
    const nStart = at; // index in norm (padded offset cancels the leading space)
    const nEnd = nStart + np.length - 1;
    const start = map[nStart]!;
    const end = map[nEnd]! + 1;
    if (!best || start < best.start) best = { phrase: p, start, end };
  }
  return best;
}

/** The sentence of `text` that contains [start, end), trimmed. Used as the quote on a receipt. */
export function sentenceAround(text: string, start: number, end: number): string {
  let s = start;
  while (s > 0 && !/[.!?]/.test(text[s - 1]!)) s--;
  let e = end;
  while (e < text.length && !/[.!?]/.test(text[e]!)) e++;
  if (e < text.length) e++;
  return text.slice(s, e).trim();
}

/** The verbatim check (D11): a quote is accepted only if, normalised, it is a substring of the cited turn. */
export function isVerbatim(quote: string, turnText: string): boolean {
  const q = normalize(quote);
  if (q.length < 3) return false;
  return ` ${normalize(turnText)} `.includes(` ${q} `) || normalize(turnText).includes(q);
}
