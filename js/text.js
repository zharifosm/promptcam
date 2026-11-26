// Text utilities: word counting, normalisation and the block model used by the prompter.

/** Fast word count (whitespace separated) that works on multi-megabyte strings. */
export function countWords(text) {
  let n = 0, inWord = false;
  for (let i = 0, len = text.length; i < len; i++) {
    const c = text.charCodeAt(i);
    const ws = c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 160 || c === 0x3000 || (c >= 0x2000 && c <= 0x200b);
    if (ws) inWord = false;
    else if (!inWord) { inWord = true; n++; }
  }
  return n;
}

const DIACRITICS = /[̀-ͯ]/g;
const NON_WORD = /[^\p{L}\p{N}]+/gu;
export function normWord(w) {
  return w.toLowerCase().normalize('NFD').replace(DIACRITICS, '').replace(NON_WORD, '');
}

export function tokenizeSpeech(s) {
  return s.split(/\s+/).map(normWord).filter(Boolean);
}

/**
 * Split a script into render blocks (paragraphs; very long paragraphs are split at
 * word boundaries) and an index of normalised words for voice matching.
 */
export function buildModel(text, maxChars = 1200) {
  const blocks = [];
  const norms = [];
  const wordBlock = [];
  const wordOffset = [];
  const paras = text.replace(/\r\n?/g, '\n').split('\n');
  const wordRe = /\S+/g;
  for (const para of paras) {
    let rest = para, cont = false;
    do {
      let piece = rest;
      if (rest.length > maxChars) {
        let cut = rest.lastIndexOf(' ', maxChars);
        if (cut < maxChars * 0.5) cut = maxChars;
        piece = rest.slice(0, cut);
        rest = rest.slice(cut).replace(/^ +/, '');
      } else rest = '';
      const bi = blocks.length;
      const block = { text: piece, cont, last: rest.length === 0, wordStart: norms.length, wordCount: 0 };
      wordRe.lastIndex = 0;
      let m;
      while ((m = wordRe.exec(piece))) {
        const n = normWord(m[0]);
        if (!n) continue;
        norms.push(n); wordBlock.push(bi); wordOffset.push(m.index);
      }
      block.wordCount = norms.length - block.wordStart;
      blocks.push(block);
      cont = true;
    } while (rest.length);
  }
  return { blocks, norms, wordBlock: Int32Array.from(wordBlock), wordOffset: Int32Array.from(wordOffset) };
}

/** Similarity between two normalised words: 1 exact, ~0.7 close, 0 otherwise. */
export function wordSim(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const la = a.length, lb = b.length;
  if (Math.min(la, lb) >= 4 && (a.startsWith(b) || b.startsWith(a))) return 0.75;
  if (Math.abs(la - lb) > 2 || Math.max(la, lb) < 4) return 0;
  const d = lev(a, b);
  const maxLen = Math.max(la, lb);
  if (d === 1) return 0.75;
  if (d === 2 && maxLen >= 7) return 0.6;
  return 0;
}

function lev(a, b) {
  const m = a.length, n = b.length;
  let prev = new Array(n + 1), cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

/**
 * Find where the speaker is in the script.
 * script: array of normalised words; pos: index of the next expected word;
 * spoken: recent normalised spoken words (most recent last).
 * Returns the index of the next word to read, or -1 if there is no confident match.
 * Uses a local alignment (Smith–Waterman style) of the last spoken words against a
 * window around the current position, which tolerates skipped / misheard words.
 */
export function matchPosition(script, pos, spoken, { back = 12, ahead = 45, minScore: minMulti = 1.6 } = {}) {
  if (!spoken.length || !script.length) return -1;
  const S = spoken.slice(-8);
  const lo = Math.max(0, pos - back), hi = Math.min(script.length - 1, pos + ahead);
  const W = hi - lo + 1;
  if (W <= 0) return -1;
  const MATCH_GAP = -0.45, MISMATCH = -0.5;
  // H[i][j]: best local alignment score ending at spoken i-1 and script lo+j-1
  let prev = new Float32Array(W + 1), cur = new Float32Array(W + 1);
  const last = S.length - 1;
  let best = -1, bestScore = 0;
  for (let i = 1; i <= S.length; i++) {
    cur[0] = 0;
    for (let j = 1; j <= W; j++) {
      const sim = wordSim(S[i - 1], script[lo + j - 1]);
      const diag = prev[j - 1] + (sim > 0 ? sim : MISMATCH);
      const v = Math.max(0, diag, prev[j] + MATCH_GAP, cur[j - 1] + MATCH_GAP);
      cur[j] = v;
      if (i - 1 === last && sim > 0) {
        const idx = lo + j - 1;
        // prefer forward, nearby positions
        const dist = idx + 1 - pos;
        const score = v - (dist < 0 ? 0.06 * -dist : 0.012 * dist);
        const minScore = S.length === 1 ? (S[0].length >= 5 && dist >= 0 && dist <= 3 ? 0.9 : 99) : minMulti;
        if (v >= minScore && score > bestScore) { bestScore = score; best = idx + 1; }
      }
    }
    [prev, cur] = [cur, prev];
  }
  return best;
}
