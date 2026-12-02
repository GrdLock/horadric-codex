// Word-level diff of two texts, for highlighting what changed in a StringList row.

export interface Piece {
  text: string;
  /** `same` in both, `del` only in the old text, `add` only in the new one. */
  op: 'same' | 'del' | 'add';
}

/** Words and the whitespace/punctuation between them, so joining the tokens gives the text back. */
export function tokenize(text: string): string[] {
  return text.match(/[\p{L}\p{N}_']+|\s+|[^\p{L}\p{N}_'\s]/gu) ?? [];
}

/** Above this many token pairs the texts are shown as one removal and one addition. */
const MAX_CELLS = 2_000_000;

export function wordDiff(oldText: string, newText: string): Piece[] {
  const a = tokenize(oldText);
  const b = tokenize(newText);
  // Common prefix and suffix first: most edits touch a few words in the middle.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head = a.slice(0, start).join('');
  const tail = a.slice(endA).join('');
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const out: Piece[] = [];
  const push = (text: string, op: Piece['op']) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.op === op) last.text += text;
    else out.push({ text, op });
  };
  push(head, 'same');
  if (midA.length * midB.length > MAX_CELLS) {
    push(midA.join(''), 'del');
    push(midB.join(''), 'add');
  } else {
    // Longest common subsequence over the middle tokens.
    const n = midA.length;
    const m = midB.length;
    const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i][j] = midA[i] === midB[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        push(midA[i], 'same');
        i++;
        j++;
      } else if (i < n && (j === m || lcs[i + 1][j] >= lcs[i][j + 1])) {
        // Removals before additions, so a replaced word reads old → new.
        push(midA[i], 'del');
        i++;
      } else {
        push(midB[j], 'add');
        j++;
      }
    }
  }
  push(tail, 'same');
  return out;
}
