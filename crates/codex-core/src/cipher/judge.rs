//! How a cipher reading is judged: does it read like English, does it contain names from the build, does the same
//! code give the same piece, and does it beat the same search on shuffled codes.
//!
//! The only shipped tables are below: letter frequencies of English and a short list of common English words in
//! rough order of use (both written for this project, general knowledge, no outside data). Everything else (word
//! and letter counts of the chosen text, the build's display names) is counted at run time and never saved.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use super::text::Corpus;

/// Letter frequencies of English, in percent, a to z.
pub const LETTER_FREQ: [f64; 26] = [
    8.2, 1.5, 2.8, 4.3, 12.7, 2.2, 2.0, 6.1, 7.0, 0.15, 0.8, 4.0, 2.4, 6.7, 7.5, 1.9, 0.1, 6.0,
    6.3, 9.1, 2.8, 1.0, 2.4, 0.15, 2.0, 0.07,
];

/// Common English words, most used first.
pub const COMMON_WORDS: &[&str] = &[
    "the", "of", "and", "to", "a", "in", "is", "it", "you", "that", "he", "was", "for", "on",
    "are", "with", "as", "i", "his", "they", "be", "at", "one", "have", "this", "from", "or",
    "had", "by", "not", "word", "but", "what", "some", "we", "can", "out", "other", "were", "all",
    "there", "when", "up", "use", "your", "how", "said", "an", "each", "she", "which", "do",
    "their", "time", "if", "will", "way", "about", "many", "then", "them", "write", "would",
    "like", "so", "these", "her", "long", "make", "thing", "see", "him", "two", "has", "look",
    "more", "day", "could", "go", "come", "did", "number", "sound", "no", "most", "people", "my",
    "over", "know", "water", "than", "call", "first", "who", "may", "down", "side", "been", "now",
    "find", "any", "new", "work", "part", "take", "get", "place", "made", "live", "where", "after",
    "back", "little", "only", "round", "man", "year", "came", "show", "every", "good", "me",
    "give", "our", "under", "name", "very", "through", "just", "form", "great", "think", "say",
    "help", "low", "line", "before", "turn", "cause", "same", "mean", "differ", "move", "right",
    "boy", "old", "too", "does", "tell", "set", "three", "want", "air", "well", "also", "play",
    "small", "end", "put", "home", "read", "hand", "port", "large", "spell", "add", "even", "land",
    "here", "must", "big", "high", "such", "follow", "act", "why", "ask", "men", "change", "went",
    "light", "kind", "off", "need", "house", "picture", "try", "us", "again", "animal", "point",
    "mother", "world", "near", "build", "self", "earth", "father", "head", "stand", "own", "page",
    "should", "country", "found", "answer", "school", "grow", "study", "still", "learn", "plant",
    "cover", "food", "sun", "four", "between", "state", "keep", "eye", "never", "last", "let",
    "thought", "city", "tree", "cross", "farm", "hard", "start", "might", "story", "saw", "far",
    "sea", "draw", "left", "late", "run", "while", "press", "close", "night", "real", "life",
    "few", "north", "open", "seem", "together", "next", "white", "children", "begin", "got",
    "walk", "example", "ease", "paper", "group", "always", "music", "those", "both", "mark",
    "often", "letter", "until", "mile", "river", "car", "feet", "care", "second", "book", "carry",
    "took", "science", "eat", "room", "friend", "began", "idea", "fish", "mountain", "stop",
    "once", "base", "hear", "horse", "cut", "sure", "watch", "color", "face", "wood", "main",
    "enough", "plain", "girl", "usual", "young", "ready", "above", "ever", "red", "list", "though",
    "feel", "talk", "bird", "soon", "body", "dog", "family", "direct", "pose", "leave", "song",
    "measure", "door", "black", "short", "hidden", "secret", "key", "stone", "gate", "dark",
    "deep", "blood", "fire", "death", "dead", "king", "lord", "east", "west", "south", "seek",
    "beneath", "below", "under", "lies",
];

const UNKNOWN_LETTER: f32 = -12.0;
const UNKNOWN_WORD: f32 = -16.0;
const MAX_WORD: usize = 20;
const SAMPLES: usize = 24;

/// Lowercase a..z as 0..25; anything else is None.
pub fn letter_index(c: char) -> Option<u8> {
    let c = c.to_ascii_lowercase();
    c.is_ascii_lowercase().then(|| c as u8 - b'a')
}

pub fn letters_of(s: &str) -> Vec<u8> {
    s.chars().filter_map(letter_index).collect()
}

/// A small fixed-seed random generator (shuffled controls and baselines must repeat run to run).
#[derive(Clone)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    pub fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next_u64() % n as u64) as usize
        }
    }
    pub fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
    pub fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() {
            v.swap(i, self.below(i + 1));
        }
    }
}

pub struct Model {
    /// log P(next letter | letter), index 26 = a word start.
    bigram: Vec<[f32; 27]>,
    words: HashMap<String, u32>,
    vocab: Vec<String>,
    word_logp: Vec<f32>,
    word_bi: HashMap<(u32, u32), u32>,
    word_n: Vec<u32>,
    names: HashSet<String>,
    letter_cdf: [f64; 26],
    corpus_letters: Vec<u8>,
    corpus_words: Vec<u32>,
    baselines: RefCell<HashMap<(bool, usize), (f32, f32)>>,
}

impl Model {
    /// Counts the corpus (and the shipped common words) into letter and word models.
    pub fn new(corpus: &Corpus, names: HashSet<String>) -> Model {
        let mut words: HashMap<String, u32> = HashMap::new();
        let mut counts: Vec<u32> = Vec::new();
        let mut corpus_words: Vec<u32> = Vec::new();
        let mut word_bi: HashMap<(u32, u32), u32> = HashMap::new();
        let mut letters = [[1.0f64; 27]; 27];
        let mut freq = [0.0f64; 26];
        let mut corpus_letters = Vec::new();
        let id_of = |w: &str, words: &mut HashMap<String, u32>, counts: &mut Vec<u32>| -> u32 {
            if let Some(&i) = words.get(w) {
                return i;
            }
            let i = counts.len() as u32;
            words.insert(w.to_string(), i);
            counts.push(0);
            i
        };
        for item in &corpus.items {
            for page in &item.pages {
                let mut prev: Option<u32> = None;
                for raw in page.split_whitespace() {
                    let w: String = raw
                        .chars()
                        .filter_map(letter_index)
                        .map(|b| (b + b'a') as char)
                        .collect();
                    if w.is_empty() {
                        prev = None;
                        continue;
                    }
                    let id = id_of(&w, &mut words, &mut counts);
                    counts[id as usize] += 1;
                    corpus_words.push(id);
                    if let Some(p) = prev {
                        *word_bi.entry((p, id)).or_default() += 1;
                    }
                    let ends = raw.ends_with(['.', '!', '?', ';', ':']);
                    prev = if ends { None } else { Some(id) };
                    let mut last = 26usize;
                    for b in w.bytes() {
                        let i = (b - b'a') as usize;
                        letters[last][i] += 1.0;
                        freq[i] += 1.0;
                        corpus_letters.push(i as u8);
                        last = i;
                    }
                }
            }
        }
        let corpus_total: f64 = counts.iter().map(|&c| c as f64).sum();
        // the common words: a Zipf-shaped share of the word model and of the letter pairs
        let harmonic: f64 = (1..=COMMON_WORDS.len()).map(|r| 1.0 / r as f64).sum();
        let mut zipf: HashMap<u32, f64> = HashMap::new();
        let weight = (corpus_total.max(2_000.0)) / harmonic;
        for (r, w) in COMMON_WORDS.iter().enumerate() {
            let id = id_of(w, &mut words, &mut counts);
            let z = 1.0 / ((r + 1) as f64 * harmonic);
            *zipf.entry(id).or_default() += z;
            let mut last = 26usize;
            for b in w.bytes() {
                let i = (b - b'a') as usize;
                letters[last][i] += z * weight;
                last = i;
            }
        }
        let word_logp: Vec<f32> = (0..counts.len())
            .map(|i| {
                let c = if corpus_total > 0.0 {
                    counts[i] as f64 / corpus_total
                } else {
                    0.0
                };
                let z = zipf.get(&(i as u32)).copied().unwrap_or(0.0);
                let p = if corpus_total > 0.0 {
                    0.6 * c + 0.4 * z
                } else {
                    z
                };
                if p > 0.0 { p.ln() as f32 } else { UNKNOWN_WORD }
            })
            .collect();
        let bigram: Vec<[f32; 27]> = letters
            .iter()
            .map(|row| {
                let total: f64 = row[..26].iter().sum();
                let mut out = [0f32; 27];
                for i in 0..26 {
                    out[i] = (row[i] / total).ln() as f32;
                }
                out
            })
            .collect();
        let total_f: f64 = freq.iter().sum();
        let mut letter_cdf = [0.0; 26];
        let mut acc = 0.0;
        let base: f64 = LETTER_FREQ.iter().sum();
        for i in 0..26 {
            let p = if total_f > 200.0 {
                freq[i] / total_f
            } else {
                LETTER_FREQ[i] / base
            };
            acc += p;
            letter_cdf[i] = acc;
        }
        let mut vocab = vec![String::new(); counts.len()];
        for (w, &i) in &words {
            vocab[i as usize] = w.clone();
        }
        Model {
            bigram,
            vocab,
            words,
            word_logp,
            word_n: counts,
            word_bi,
            names,
            letter_cdf,
            corpus_letters,
            corpus_words,
            baselines: RefCell::new(HashMap::new()),
        }
    }

    fn word_id(&self, w: &str) -> Option<u32> {
        self.words.get(w).copied()
    }

    /// log P(w | prev): the corpus pair count blended with the word's own share.
    fn word_score(&self, prev: Option<u32>, w: Option<u32>) -> f32 {
        let Some(w) = w else { return UNKNOWN_WORD };
        let uni = self.word_logp[w as usize];
        let Some(p) = prev else { return uni };
        let n = self.word_n[p as usize];
        let pair = self.word_bi.get(&(p, w)).copied().unwrap_or(0);
        if n == 0 || pair == 0 {
            return uni + (0.3f32).ln();
        }
        (0.7 * pair as f32 / n as f32 + 0.3 * uni.exp()).ln()
    }

    /// log P(letter b after letter a), a = None at a word start.
    pub fn letter_pair(&self, a: Option<u8>, b: u8) -> f32 {
        self.bigram[a.map_or(26, |x| x as usize)][b as usize]
    }

    /// log P(word w after word prev).
    pub fn word_pair(&self, prev: Option<&str>, w: &str) -> f32 {
        let p = prev.and_then(|p| self.word_id(&p.to_lowercase()));
        self.word_score(p, self.word_id(&w.to_lowercase()))
    }

    /// Quick score for many readings: mean letter-pair log chance (letters), or mean word log chance (words).
    pub fn fast(&self, pieces: &[String], words: bool) -> f32 {
        if words {
            let mut sum = 0.0;
            let mut prev = None;
            for p in pieces {
                let w = self.word_id(&p.to_lowercase());
                sum += self.word_score(prev, w);
                prev = w;
            }
            return sum / pieces.len().max(1) as f32;
        }
        let mut sum = 0.0;
        let mut n = 0usize;
        let mut last = 26usize;
        for p in pieces {
            let mut any = false;
            for c in p.chars() {
                match letter_index(c) {
                    Some(i) => {
                        sum += self.bigram[last][i as usize];
                        last = i as usize;
                        any = true;
                    }
                    None if c.is_whitespace() => last = 26,
                    None => {
                        sum += UNKNOWN_LETTER;
                        last = 26;
                    }
                }
                n += 1;
            }
            if !any && p.is_empty() {
                sum += UNKNOWN_LETTER;
                n += 1;
            }
        }
        sum / n.max(1) as f32
    }

    /// The best split of a letter run into known words (unknown letters cost a lot), as (start, end, known).
    pub fn segment(&self, letters: &[u8]) -> Vec<(usize, usize, bool)> {
        let n = letters.len();
        let mut best = vec![f32::NEG_INFINITY; n + 1];
        let mut back = vec![(0usize, false); n + 1];
        best[0] = 0.0;
        let mut buf = String::with_capacity(MAX_WORD);
        for i in 1..=n {
            for j in i.saturating_sub(MAX_WORD)..i {
                if best[j] == f32::NEG_INFINITY {
                    continue;
                }
                buf.clear();
                buf.extend(letters[j..i].iter().map(|&b| (b + b'a') as char));
                let (cost, known) = match self.word_id(&buf) {
                    Some(w) => (self.word_logp[w as usize], true),
                    None if i - j == 1 => (UNKNOWN_LETTER, false),
                    None => continue,
                };
                if best[j] + cost > best[i] {
                    best[i] = best[j] + cost;
                    back[i] = (j, known);
                }
            }
        }
        let mut out = Vec::new();
        let mut i = n;
        while i > 0 {
            let (j, known) = back[i];
            out.push((j, i, known));
            i = j;
        }
        out.reverse();
        out
    }

    /// Per-letter log chance of a letter run as English words.
    fn letters_score(&self, letters: &[u8]) -> f32 {
        if letters.is_empty() {
            return UNKNOWN_LETTER;
        }
        let mut sum = 0.0;
        let mut prev = None;
        let mut buf = String::new();
        for (a, b, known) in self.segment(letters) {
            if known {
                buf.clear();
                buf.extend(letters[a..b].iter().map(|&x| (x + b'a') as char));
                let w = self.word_id(&buf);
                sum += self.word_score(prev, w);
                prev = w;
            } else {
                sum += UNKNOWN_LETTER;
                prev = None;
            }
        }
        sum / letters.len() as f32
    }

    fn words_score(&self, words: &[String]) -> f32 {
        let mut sum = 0.0;
        let mut prev = None;
        for w in words {
            let id = self.word_id(&w.to_lowercase());
            sum += self.word_score(prev, id);
            prev = id;
        }
        sum / words.len().max(1) as f32
    }

    fn random_letter(&self, rng: &mut Rng) -> u8 {
        let u = rng.unit();
        self.letter_cdf.iter().position(|&c| u <= c).unwrap_or(25) as u8
    }

    /// (chance level, English level) for `len` letters or words.
    fn baseline(&self, words: bool, len: usize) -> (f32, f32) {
        let len = len.clamp(1, 400);
        if let Some(&b) = self.baselines.borrow().get(&(words, len)) {
            return b;
        }
        let mut rng = Rng::new(len as u64 * 31 + words as u64);
        let mut rnd = 0.0;
        let mut eng = 0.0;
        for _ in 0..SAMPLES {
            if words {
                let pick: Vec<String> = (0..len)
                    .map(|_| {
                        if self.corpus_words.is_empty() {
                            COMMON_WORDS[rng.below(COMMON_WORDS.len())].to_string()
                        } else {
                            let id = self.corpus_words[rng.below(self.corpus_words.len())];
                            self.vocab[id as usize].clone()
                        }
                    })
                    .collect();
                rnd += self.words_score(&pick);
                eng += self.words_score(&self.english_words(len, &mut rng));
            } else {
                let pick: Vec<u8> = (0..len).map(|_| self.random_letter(&mut rng)).collect();
                rnd += self.letters_score(&pick);
                eng += self.letters_score(&self.english_letters(len, &mut rng));
            }
        }
        let b = (rnd / SAMPLES as f32, eng / SAMPLES as f32);
        self.baselines.borrow_mut().insert((words, len), b);
        b
    }

    fn english_letters(&self, len: usize, rng: &mut Rng) -> Vec<u8> {
        if self.corpus_letters.len() > len * 4 {
            let at = rng.below(self.corpus_letters.len() - len);
            return self.corpus_letters[at..at + len].to_vec();
        }
        let mut out = Vec::new();
        while out.len() < len {
            out.extend(COMMON_WORDS[rng.below(40)].bytes().map(|b| b - b'a'));
        }
        out.truncate(len);
        out
    }

    fn english_words(&self, len: usize, rng: &mut Rng) -> Vec<String> {
        if self.corpus_words.len() > len * 4 {
            let at = rng.below(self.corpus_words.len() - len);
            return self.corpus_words[at..at + len]
                .iter()
                .map(|&i| self.vocab[i as usize].clone())
                .collect();
        }
        (0..len)
            .map(|_| COMMON_WORDS[rng.below(40)].to_string())
            .collect()
    }

    /// 0–100: how close to English a reading is, between chance (0) and real text of the same length (100).
    pub fn readable(&self, pieces: &[String], words: bool) -> f64 {
        if words {
            let ws: Vec<String> = pieces.iter().filter(|p| !p.is_empty()).cloned().collect();
            if ws.is_empty() {
                return 0.0;
            }
            let s = self.words_score(&ws);
            let (rnd, eng) = self.baseline(true, ws.len());
            return scale(s, rnd, eng);
        }
        let joined: String = pieces.concat();
        let ls = letters_of(&joined);
        let unknown = joined
            .chars()
            .filter(|c| !c.is_alphabetic() && !c.is_whitespace())
            .count();
        if ls.len() < 2 {
            return 0.0;
        }
        let s = (self.letters_score(&ls) * ls.len() as f32 + UNKNOWN_LETTER * unknown as f32)
            / (ls.len() + unknown) as f32;
        let (rnd, eng) = self.baseline(false, ls.len());
        scale(s, rnd, eng)
    }

    /// The build's display-name words found in a reading.
    pub fn names_in(&self, pieces: &[String], words: bool) -> Vec<String> {
        if self.names.is_empty() {
            return Vec::new();
        }
        let mut found: Vec<String> = Vec::new();
        if words {
            for p in pieces {
                let w = p.to_lowercase();
                if self.names.contains(&w) && !found.contains(&w) {
                    found.push(w);
                }
            }
            return found;
        }
        let s: String = letters_of(&pieces.concat())
            .iter()
            .map(|&b| (b + b'a') as char)
            .collect();
        let b = s.as_bytes();
        for i in 0..b.len() {
            for len in (4..=14).rev() {
                if i + len > b.len() {
                    continue;
                }
                let w = &s[i..i + len];
                if self.names.contains(w) && !found.iter().any(|f| f == w) {
                    found.push(w.to_string());
                    break;
                }
            }
        }
        found
    }
}

fn scale(s: f32, rnd: f32, eng: f32) -> f64 {
    let span = (eng - rnd).max(0.5);
    (((s - rnd) / span) as f64 * 100.0).clamp(0.0, 100.0)
}

/// Of the codes that appear more than once, the share whose pieces agree (None when no code repeats).
pub fn consistency(keys: &[String], pieces: &[String]) -> Option<f64> {
    let mut by: HashMap<&str, Vec<&str>> = HashMap::new();
    for (k, p) in keys.iter().zip(pieces) {
        by.entry(k.as_str()).or_default().push(p.as_str());
    }
    let mut pairs = 0usize;
    let mut same = 0usize;
    for v in by.values().filter(|v| v.len() > 1) {
        for i in 1..v.len() {
            pairs += 1;
            if v[i].eq_ignore_ascii_case(v[0]) {
                same += 1;
            }
        }
    }
    (pairs > 0).then(|| same as f64 / pairs as f64)
}

#[cfg(test)]
mod tests {
    use super::super::text::{Corpus, Item};
    use super::*;

    fn corpus() -> Corpus {
        Corpus {
            items: vec![Item {
                name: "t".into(),
                source: "pasted".into(),
                pages: vec![
                    "The old mill stands by the river where the miller kept his stone.".repeat(20),
                ],
            }],
        }
    }

    #[test]
    fn english_reads_better_than_noise() {
        let m = Model::new(&corpus(), HashSet::new());
        let good = m.readable(&["meetattheoldmill".to_string()], false);
        let bad = m.readable(&["xqzvbkwpqjfhgtyr".to_string()], false);
        assert!(good > 60.0 && bad < 20.0, "{good} {bad}");
        assert!(m.fast(&["themill".into()], false) > m.fast(&["qxzjvkw".into()], false));
        assert_eq!(
            consistency(
                &["1".into(), "1".into(), "2".into()],
                &["a".into(), "a".into(), "b".into()]
            ),
            Some(1.0)
        );
        assert_eq!(
            consistency(&["1".into(), "2".into()], &["a".into(), "b".into()]),
            None
        );
    }
}
