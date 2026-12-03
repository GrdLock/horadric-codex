//! The bits of JavaScript behaviour that d4data's `parse.js` output depends on, so the JSON the app writes matches
//! d4data's byte for byte: insertion-ordered objects whose `undefined` values `JSON.stringify` drops, integer-like keys
//! ordered first, `Number.prototype.toString`, `String.prototype.trim`, `Buffer.subarray` clamping and
//! `JSON.stringify(value, null, ' ')`.

use std::collections::HashSet;

/// A JavaScript value as parse.js builds it.
#[derive(Debug, Clone, PartialEq)]
pub enum V<'d> {
    Undef,
    Null,
    Bool(bool),
    Int(i64),
    Num(f64),
    Str(String),
    Arr(Vec<V<'d>>),
    Obj(Obj<'d>),
}

impl V<'_> {
    /// JavaScript truthiness.
    pub fn truthy(&self) -> bool {
        match self {
            V::Undef | V::Null => false,
            V::Bool(b) => *b,
            V::Int(i) => *i != 0,
            V::Num(f) => *f != 0.0 && !f.is_nan(),
            V::Str(s) => !s.is_empty(),
            V::Arr(_) | V::Obj(_) => true,
        }
    }

    pub fn get(&self, key: &str) -> Option<&Self> {
        match self {
            V::Obj(o) => o.get(key),
            _ => None,
        }
    }
}

/// An object with string keys in insertion order (no key here is integer-like). Setting an existing key keeps its
/// place, as in JavaScript.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Obj<'d>(pub Vec<(&'d str, V<'d>)>);

impl<'d> Obj<'d> {
    pub fn set(&mut self, key: &'d str, value: V<'d>) {
        match self.0.iter_mut().find(|(k, _)| *k == key) {
            Some(slot) => slot.1 = value,
            None => self.0.push((key, value)),
        }
    }

    pub fn get(&self, key: &str) -> Option<&V<'d>> {
        self.0.iter().find(|(k, _)| *k == key).map(|(_, v)| v)
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// `JSON.stringify(value, null, ' ')`.
pub fn stringify_pretty(value: &V<'_>, out: &mut Vec<u8>) {
    write_value(value, out, 0);
}

fn indent(out: &mut Vec<u8>, depth: usize) {
    out.push(b'\n');
    out.resize(out.len() + depth, b' ');
}

fn write_value(value: &V<'_>, out: &mut Vec<u8>, depth: usize) {
    match value {
        V::Undef | V::Null => out.extend_from_slice(b"null"),
        V::Bool(true) => out.extend_from_slice(b"true"),
        V::Bool(false) => out.extend_from_slice(b"false"),
        V::Int(i) => out.extend_from_slice(i.to_string().as_bytes()),
        V::Num(f) => number(*f, out),
        V::Str(s) => string(s, out),
        V::Arr(items) => {
            if items.is_empty() {
                out.extend_from_slice(b"[]");
                return;
            }
            out.push(b'[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                indent(out, depth + 1);
                write_value(item, out, depth + 1);
            }
            indent(out, depth);
            out.push(b']');
        }
        V::Obj(obj) => {
            let mut first = true;
            for (k, v) in &obj.0 {
                if matches!(v, V::Undef) {
                    continue;
                }
                out.push(if first { b'{' } else { b',' });
                first = false;
                indent(out, depth + 1);
                string(k, out);
                out.extend_from_slice(b": ");
                write_value(v, out, depth + 1);
            }
            if first {
                out.extend_from_slice(b"{}");
            } else {
                indent(out, depth);
                out.push(b'}');
            }
        }
    }
}

/// A JSON string as `JSON.stringify` writes it.
pub fn string(s: &str, out: &mut Vec<u8>) {
    out.push(b'"');
    let mut start = 0;
    let bytes = s.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        let esc: &[u8] = match b {
            b'"' => b"\\\"",
            b'\\' => b"\\\\",
            0x08 => b"\\b",
            0x0C => b"\\f",
            b'\n' => b"\\n",
            b'\r' => b"\\r",
            b'\t' => b"\\t",
            0..=0x1F => b"",
            _ => continue,
        };
        out.extend_from_slice(&bytes[start..i]);
        if esc.is_empty() {
            out.extend_from_slice(format!("\\u{b:04x}").as_bytes());
        } else {
            out.extend_from_slice(esc);
        }
        start = i + 1;
    }
    out.extend_from_slice(&bytes[start..]);
    out.push(b'"');
}

/// A number as `JSON.stringify` writes it: `Number.prototype.toString`, with NaN and the infinities as `null`.
pub fn number(x: f64, out: &mut Vec<u8>) {
    if !x.is_finite() {
        out.extend_from_slice(b"null");
        return;
    }
    if x == 0.0 {
        out.push(b'0');
        return;
    }
    let (digits, exp) = shortest(x.abs());
    let k = digits.len() as i32;
    let n = exp + 1;
    if x < 0.0 {
        out.push(b'-');
    }
    if k <= n && n <= 21 {
        out.extend_from_slice(&digits);
        out.resize(out.len() + (n - k) as usize, b'0');
    } else if 0 < n && n <= 21 {
        out.extend_from_slice(&digits[..n as usize]);
        out.push(b'.');
        out.extend_from_slice(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        out.extend_from_slice(b"0.");
        out.resize(out.len() + (-n) as usize, b'0');
        out.extend_from_slice(&digits);
    } else {
        out.push(digits[0]);
        if k > 1 {
            out.push(b'.');
            out.extend_from_slice(&digits[1..]);
        }
        let e = n - 1;
        out.push(b'e');
        out.push(if e >= 0 { b'+' } else { b'-' });
        out.extend_from_slice(e.unsigned_abs().to_string().as_bytes());
    }
}

fn sci_parts(s: &str) -> (Vec<u8>, i32) {
    let (mantissa, exp) = s.split_once('e').unwrap_or((s, "0"));
    (
        mantissa.bytes().filter(|c| *c != b'.').collect(),
        exp.parse().unwrap_or(0),
    )
}

/// The shortest digits that round-trip, as in ECMAScript's Number::toString: when the value lies exactly halfway
/// between two such digit strings, the even one (V8 does this; Rust's `{:e}` rounds up).
fn shortest(x: f64) -> (Vec<u8>, i32) {
    let (digits, exp) = sci_parts(&format!("{x:e}"));
    let k = digits.len();
    // x's exact value has k + 1 digits ending in 5: a tie between the k-digit strings on either side
    let (exact, exact_exp) = sci_parts(&format!("{:.*e}", k + 30, x));
    if exact.get(k) != Some(&b'5') || exact[k + 1..].iter().any(|c| *c != b'0') {
        return (digits, exp);
    }
    let low = exact[..k].to_vec();
    let mut high = low.clone();
    let mut high_exp = exact_exp;
    let mut i = k;
    loop {
        if i == 0 {
            high.insert(0, b'1');
            high.pop();
            high_exp += 1;
            break;
        }
        i -= 1;
        if high[i] == b'9' {
            high[i] = b'0';
        } else {
            high[i] += 1;
            break;
        }
    }
    let (cand, cand_exp) = if (low[k - 1] - b'0').is_multiple_of(2) {
        (low, exact_exp)
    } else {
        (high, high_exp)
    };
    if cand.last() == Some(&b'0') {
        return (digits, exp);
    }
    let text = format!(
        "{}.{}e{cand_exp}",
        cand[0] as char,
        std::str::from_utf8(&cand[1..]).unwrap_or("")
    );
    if text.parse::<f64>() == Ok(x) {
        (cand, cand_exp)
    } else {
        (digits, exp)
    }
}

/// `String.prototype.trim`: JavaScript's white space and line terminators (U+FEFF yes, U+0085 no).
pub fn trim(s: &str) -> &str {
    fn js_space(c: char) -> bool {
        matches!(
            c,
            '\u{9}'..='\u{D}'
                | ' '
                | '\u{A0}'
                | '\u{1680}'
                | '\u{2000}'..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
        )
    }
    s.trim_matches(js_space)
}

/// `Buffer.subarray(start, end)` with JavaScript numbers: NaN is 0, fractions are cut, negative positions count from
/// the end, everything is clamped to the buffer.
pub fn subarray(buf: &[u8], start: f64, end: f64) -> &[u8] {
    let len = buf.len() as f64;
    let clamp = |i: f64| -> usize {
        let i = if i.is_nan() { 0.0 } else { i.trunc() };
        (if i < 0.0 {
            (len + i).max(0.0)
        } else {
            i.min(len)
        }) as usize
    };
    let (s, e) = (clamp(start), clamp(end));
    if e <= s { &[] } else { &buf[s..e] }
}

/// `Buffer.toString()`: UTF-8 with replacement characters.
pub fn utf8(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// `Buffer.toString('base64')`.
pub fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            T[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            T[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// d4data's GBID hash: `h = h * 33 + c` over the UTF-16 code units of the lowercased name.
pub fn gbid_hash(s: &str) -> u32 {
    s.to_lowercase()
        .encode_utf16()
        .fold(0u32, |h, c| h.wrapping_mul(33).wrapping_add(u32::from(c)))
}

/// Is this an array-index key, which JavaScript objects list first, in ascending order?
pub fn index_key(k: i64) -> bool {
    (0..=4_294_967_294).contains(&k)
}

/// Keys in the order a JavaScript object lists them: array-index keys ascending, then the rest in insertion order.
pub fn key_order(keys: impl IntoIterator<Item = i64>) -> Vec<i64> {
    let mut seen = HashSet::new();
    let mut index = Vec::new();
    let mut rest = Vec::new();
    for k in keys {
        if seen.insert(k) {
            if index_key(k) {
                index.push(k);
            } else {
                rest.push(k);
            }
        }
    }
    index.sort_unstable();
    index.extend(rest);
    index
}

#[cfg(test)]
mod tests {
    use super::*;

    fn num(x: f64) -> String {
        let mut out = Vec::new();
        number(x, &mut out);
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn numbers_like_javascript() {
        assert_eq!(num(0.0), "0");
        assert_eq!(num(-0.0), "0");
        assert_eq!(num(1.0), "1");
        assert_eq!(num(-3.0), "-3");
        assert_eq!(num(0.1), "0.1");
        assert_eq!(num(f64::from(0.1f32)), "0.10000000149011612");
        assert_eq!(num(123.456), "123.456");
        assert_eq!(num(1e21), "1e+21");
        assert_eq!(num(1e20), "100000000000000000000");
        assert_eq!(num(1.5e-7), "1.5e-7");
        assert_eq!(num(1e-7), "1e-7");
        assert_eq!(num(0.000001), "0.000001");
        assert_eq!(num(0.0000015), "0.0000015");
        assert_eq!(num(f64::from(f32::MAX)), "3.4028234663852886e+38");
        assert_eq!(num(f64::from(f32::MIN_POSITIVE)), "1.1754943508222875e-38");
        // halfway between two shortest forms: the even last digit, as V8 prints
        assert_eq!(num(f64::from(82.249_3_f32)), "82.24929809570312");
        assert_eq!(num(12.340164184570312), "12.340164184570312");
        assert_eq!(num(0.5), "0.5");
        assert_eq!(num(f64::NAN), "null");
        assert_eq!(num(f64::INFINITY), "null");
    }

    #[test]
    fn stringify_like_javascript() {
        let mut o = Obj::default();
        o.set("a", V::Int(1));
        o.set("gone", V::Undef);
        o.set("s", V::Str("q\"\\\n\u{1}é".into()));
        o.set("arr", V::Arr(vec![V::Undef, V::Bool(true), V::Arr(vec![])]));
        o.set("empty", V::Obj(Obj::default()));
        o.set("a", V::Int(2)); // keeps its place
        let mut out = Vec::new();
        stringify_pretty(&V::Obj(o), &mut out);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "{\n \"a\": 2,\n \"s\": \"q\\\"\\\\\\n\\u0001é\",\n \"arr\": [\n  null,\n  true,\n  []\n ],\n \"empty\": {}\n}"
        );
        let mut only_undef = Obj::default();
        only_undef.set("x", V::Undef);
        let mut out = Vec::new();
        stringify_pretty(&V::Obj(only_undef), &mut out);
        assert_eq!(out, b"{}");
    }

    #[test]
    fn helpers() {
        assert_eq!(trim("\u{FEFF} a b \n"), "a b");
        assert_eq!(trim("\u{85}x"), "\u{85}x");
        assert_eq!(subarray(b"abcdef", 1.0, 3.0), b"bc");
        assert_eq!(subarray(b"abcdef", -2.0, 10.0), b"ef");
        assert_eq!(subarray(b"abcdef", 4.0, 2.0), b"");
        assert_eq!(subarray(b"abcdef", 0.0, -1.0), b"abcde");
        assert_eq!(subarray(b"abcdef", 2.0, f64::NAN), b"");
        assert_eq!(subarray(b"abcdef", f64::NAN, f64::INFINITY), b"abcdef");
        assert_eq!(base64(b"ab"), "YWI=");
        assert_eq!(base64(b"abc"), "YWJj");
        assert_eq!(base64(b"a"), "YQ==");
        // the same hash as hLabel / GBID values: h = h * 33 + c over the lowercased name
        assert_eq!(gbid_hash("A"), 97);
        assert_eq!(gbid_hash("ab"), 97 * 33 + 98);
        assert_eq!(key_order([5, -1, 2, 5, -3, 0]), [0, 2, 5, -1, -3]);
        assert!(!index_key(4_294_967_295));
    }
}
