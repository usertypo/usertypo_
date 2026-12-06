// Chat word filter: English, Hindi (Devanagari + Latin spelling) and Telugu (Telugu script + Latin spelling).
// Shared by the chat worker (Community, DMs) and the multiplayer worker (room chat). Plain JS, no dependencies.
//
// Matching is case-insensitive and sees through simple disguises:
//   niGGa, N1GG@, f.u.c.k, fuuuck, sh!t, a$$, Devanagari with or without the nukta / chandrabindu.
// Matches are replaced with one * per character.
//
// Two kinds of entries:
//   'word'   (written '=word') only as a whole word, plus an optional plural s/es: '=ass' hits "ass", "a$$es",
//            but not "class", "assignment" or "passage".
//   'stem'   (no '=') anywhere inside a word, and the whole word is masked: 'fuck' hits "motherfucking".
// Short or ambiguous words are whole-word only so normal words (Gandhi, dengue, peacock, Scunthorpe) stay untouched.

const ENGLISH = [
  // stems
  'fuck', 'phuck', 'motherf', 'shit', 'bitch', 'biatch', 'nigger', 'nigga', 'faggot', 'fagot',
  'whore', 'slut', 'asshole', 'arsehole', 'dumbass', 'jackass', 'bastard', 'retard', 'wanker', 'dickhead',
  'cocksuck', 'dildo', 'jizz',
  // whole words
  '=ass', '=arse', '=fck', '=fuk', '=fuq', '=cunt', '=twat', '=dick', '=cock', '=pussy', '=pussies', '=prick', '=wank', '=cum',
  '=tits', '=titty', '=titties', '=boobs', '=bollocks', '=fag', '=rape', '=rapist', '=hoe', '=thot',
  '=stfu', '=chink', '=spic', '=kike', '=coon', '=paki', '=tranny',
];

const HINDI_LATIN = [
  // stems
  'madarchod', 'maderchod', 'madharchod', 'maadarchod', 'behenchod', 'behanchod', 'bahenchod', 'bhenchod',
  'benchod', 'bhanchod', 'bhainchod', 'chutiya', 'chutiye', 'chutia', 'chootiya', 'chootia', 'lodu', 'gaand', 'gandu', 'bhosdi', 'bhosda', 'bhosad', 'bhosri',
  'randwa', 'haramkhor', 'harami', 'haraami', 'haramzada', 'haramzade', 'haramjada', 'kutiya', 'jhant',
  'jhaant', 'chudai', 'chudwa', 'chodu', 'bhadwa', 'bhadwe', 'bhadva',
  // whole words
  '=chut', '=choot', '=lund', '=loda', '=lauda', '=laude', '=lavda', '=lavde', '=lawda', '=lawde', '=gand', '=randi', '=kamina', '=kamine', '=kameena', '=kameene',
  '=tatti', '=bsdk', '=bkl', '=mkc', '=bkc', '=mcbc',
];

const HINDI_DEVANAGARI = [
  // stems
  'मादरचोद', 'मादरचो', 'बहनचोद', 'बहनचो', 'बहेनचोद', 'बेहनचोद', 'भेनचोद', 'भैनचोद', 'चूतिया', 'चुतिया', 'चूतिये',
  'चुतिये', 'लौड़ा', 'लौड़े', 'लोड़ा', 'लवड़ा', 'लवड़े', 'गांड', 'गांडू', 'भोसड़ी', 'भोसड़ा', 'भोसड़', 'रंडी', 'रण्डी',
  'हरामी', 'हरामज़ादा', 'हरामज़ादे', 'हरामखोर', 'कुतिया', 'झांट', 'चुदाई', 'चोदू', 'भड़वा', 'भड़वे',
  // whole words
  '=चूत', '=चुत', '=लंड', '=लण्ड', '=कमीना', '=कमीने', '=टट्टी',
];

const TELUGU_LATIN = [
  // stems
  'dengey', 'dengei', 'dengai', 'dengutha', 'dengina', 'dengichu', 'denguta', 'lanja', 'erripuku',
  'erripooku', 'kojja', 'neeyamma',
  // whole words
  '=dengu', '=puku', '=pooku', '=sulli', '=modda', '=moddha',
];

const TELUGU_SCRIPT = [
  // stems
  'దెంగు', 'దెంగే', 'దెంగి', 'దెంగా', 'దెంగెయ్', 'లంజ', 'మొడ్డ', 'పూకు', 'కొజ్జ', 'నీయమ్మ',
  // whole words
  '=ముండ', '=సుల్లి', '=గుద్ద',
];

export const PROFANITY_LISTS = { ENGLISH, HINDI_LATIN, HINDI_DEVANAGARI, TELUGU_LATIN, TELUGU_SCRIPT };

// Look-alike characters people swap in for Latin letters (the regex is already case-insensitive).
const LOOKALIKES = {
  a: '4@', b: '8', e: '3', g: '9', i: '1!|', l: '1|', o: '0', s: '5$', t: '7',
};

// Characters that may be slipped between letters: . _ * - and invisible zero-width characters (no spaces,
// so two separate words never join up into one match).
const SEP = '[._*\\-\\u200B-\\u200D\\u2060\\uFEFF]*';
const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}]';
const NUKTA = '़';

function escapeRe(text) {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
}

function isDevanagari(ch) {
  const c = ch.codePointAt(0);
  return c >= 0x0900 && c <= 0x097f;
}

/** Regex source for one entry (without boundaries). */
function entrySource(word) {
  const chars = Array.from(word.normalize('NFC').toLowerCase().replaceAll(NUKTA, ''));
  return chars.map((ch) => {
    if (/[a-z]/.test(ch)) return `[${escapeRe(ch + (LOOKALIKES[ch] || ''))}]{1,12}`;
    // Chandrabindu and anusvara are used interchangeably (गाँड / गांड).
    if (ch === 'ँ' || ch === 'ं') return '[ँं]';
    // Devanagari letters may or may not carry a nukta (ड / ड़).
    return escapeRe(ch) + (isDevanagari(ch) ? `${NUKTA}?` : '');
  }).join(SEP);
}

function buildRegexes() {
  const all = [...ENGLISH, ...HINDI_LATIN, ...HINDI_DEVANAGARI, ...TELUGU_LATIN, ...TELUGU_SCRIPT];
  const words = [];
  const stems = [];
  for (const entry of new Set(all)) {
    if (entry.startsWith('=')) words.push(entry.slice(1));
    else stems.push(entry);
  }
  // Longest first, so the longer spelling wins where two overlap.
  const alt = (list) => list.sort((a, b) => b.length - a.length).map(entrySource).join('|');
  return {
    word: new RegExp(`(?<!${WORD_CHAR})(?:${alt(words)})(?:${SEP}[e3]?${SEP}[s5$]{1,4})?(?![\\p{L}\\p{M}])`, 'giu'),
    stem: new RegExp(`(?:${alt(stems)})`, 'giu'),
  };
}

const RE = buildRegexes();
const WORD_CHAR_RE = new RegExp(`^${WORD_CHAR}$`, 'u');

/** [start, end) code-unit ranges to mask. */
function findRanges(text) {
  const ranges = [];
  for (const m of text.matchAll(RE.word)) ranges.push([m.index, m.index + m[0].length]);
  for (const m of text.matchAll(RE.stem)) {
    // Mask the whole word the stem sits in ("motherfucking", not "mother****ing").
    let start = m.index;
    let end = m.index + m[0].length;
    while (start > 0 && WORD_CHAR_RE.test(text[start - 1])) start -= 1;
    while (end < text.length && WORD_CHAR_RE.test(text[end])) end += 1;
    ranges.push([start, end]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

/** True when the text contains a filtered word. */
export function hasProfanity(text) {
  return findRanges(String(text ?? '')).length > 0;
}

/** The text with every filtered word replaced by asterisks (one per character). */
export function maskProfanity(text) {
  const input = String(text ?? '');
  const ranges = findRanges(input);
  if (!ranges.length) return input;
  let out = '';
  let pos = 0;
  for (const [start, end] of ranges) {
    out += input.slice(pos, start) + '*'.repeat(Array.from(input.slice(start, end)).length);
    pos = end;
  }
  return out + input.slice(pos);
}
