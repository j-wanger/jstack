// Extracted verbatim from nana-pi packages/nana-pack/bin/review-round.mjs (readVerdict,
// unreadVerdictDetail) at donor commit b0ed1491e95cf6c688efb1117d0fa1cab93c51b9. See docs/history/PROVENANCE.md.
import { FIRST_LINE_LABEL_STEMS, FIRST_LINE_LABEL_WORDS, UNREAD_VERDICT_CONDITIONS, VERDICT_LOOKALIKE_FOLD } from './verdict-config.mjs';

export function readVerdict(text) {
  text = String(text ?? '');
  if (text.startsWith('\uFEFF')) text = text.slice(1);
  const lines = text.split(/\r?\n/);
  const nonblank = lines.map((line, index) => ({ number: index + 1, text: line })).filter((line) => line.text.trim() !== '');
  if (nonblank.length === 0) {
    return { verdict: null, selected: null, condition: UNREAD_VERDICT_CONDITIONS.EMPTY_OUTPUT, trigger: null };
  }
  const first = nonblank[0];
  const final = nonblank.at(-1);
  const fold = (line) => [...line].map((char) => VERDICT_LOOKALIKE_FOLD[char] ?? char).join('');
  const canon = (line) => fold(fold(line.replace(/\p{Default_Ignorable_Code_Point}/gu, ''))
    .normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '')).toLowerCase();
  const carries = (line) => /(?<![a-z0-9_])verdict:/.test(canon(line));
  const marks = '[*_`]*';
  const score = `(?:\\s+${marks}(?:\\(\\d+/\\d+\\)|—\\s*\\d+/\\d+|\\d+/\\d+)${marks})?`;
  const finalGrammar = new RegExp(`^[\\s#>_*\\x60-]*VERDICT:${marks}\\s+${marks}([A-Z]+(?:-[A-Z]+)*)${marks}${score}[.,;:]?${marks}\\s*$`);
  const firstGrammar = /^VERDICT: ([A-Z]+(?:-[A-Z]+)*)(?: \(\d+\/\d+\)| — \d+\/\d+| \d+\/\d+)?\.?\s*$/;

  if (carries(final.text)) {
    const verdict = finalGrammar.exec(final.text)?.[1] ?? null;
    if (!verdict) {
      return { verdict: null, selected: final, condition: UNREAD_VERDICT_CONDITIONS.FINAL_LINE_GRAMMAR, trigger: null };
    }
    if (nonblank.length > 1 && carries(first.text)) {
      const firstWord = firstGrammar.exec(first.text)?.[1] ?? null;
      const labelWords = new Set([...FIRST_LINE_LABEL_WORDS, verdict.toLowerCase()]);
      const labelText = canon(first.text.replace(/\u00AD/g, ' '))
        .replace(/[\u2010-\u2015]/g, '-')
        .replace(/\b(send)\s+(back)\b|\b(fix)\s+(first)\b|\b(request)\s+(changes)\b/g,
          (_, send, back, fix, first, request, changes) => `${send ?? fix ?? request}-${back ?? first ?? changes}`);
      const holdsLabel = firstWord !== null || (labelText.match(/[a-z]+(?:-[a-z]+)*/g) ?? [])
        .some(word => labelWords.has(word) || FIRST_LINE_LABEL_STEMS.some(stem => word.startsWith(stem)));
      if (holdsLabel && firstWord !== verdict) {
        return { verdict: null, selected: final, condition: UNREAD_VERDICT_CONDITIONS.FIRST_LINE_CONFLICT, trigger: first };
      }
    }
    return { verdict, selected: final, condition: null, trigger: null };
  }

  const verdict = firstGrammar.exec(first.text)?.[1] ?? null;
  if (!verdict) {
    return { verdict: null, selected: first, condition: UNREAD_VERDICT_CONDITIONS.FIRST_LINE_GRAMMAR, trigger: null };
  }
  const trigger = nonblank.slice(1).find((line) => canon(line.text).includes('verdict')) ?? null;
  if (trigger) {
    return { verdict: null, selected: first, condition: UNREAD_VERDICT_CONDITIONS.LATER_MENTION, trigger };
  }
  return { verdict, selected: first, condition: null, trigger: null };
}
/** Format the selected physical line and conflict for both recording and confirmation diagnostics. */
export function unreadVerdictDetail(parsed) {
  const selected = parsed.selected ?? { number: 1, text: '' };
  const trigger = parsed.trigger ? `; line ${parsed.trigger.number} ${JSON.stringify(parsed.trigger.text)}` : '';
  return `selected line ${selected.number} ${JSON.stringify(selected.text)} — ${parsed.condition}${trigger}`;
}

// jstack addition (not from the donor): structured findings for the owner's report.
const FINDING = /^[\s>*_#|-]*(?:\d+\.\s*)?\**\s*(MUST|SHOULD|NOTE)(?![-\w])\s*(\d+)?\s*(?:\(([^)]*)\))?\s*\**\s*(?:[:.—–]|-(?=\s))\s*\**\s*(.+)$/;
// The whole text says there is nothing; "None of the tests cover X" is a finding.
const NONE = /^(none|n\/a|nothing)(?:[.\s]*$|\s+(?:found|identified|noted|raised|observed|seen)\b)/i;
export function readFindings(text) {
  return String(text ?? '').split(/\r?\n/).map((l) => FINDING.exec(l)).filter(Boolean)
    .map((m) => ({ cls: m[1], n: m[2] ? Number(m[2]) : null, tag: m[3] ?? null, text: m[4].replace(/[*|]+/g, '').trim().slice(0, 300) }))
    .filter((f) => f.text && !NONE.test(f.text));
}
