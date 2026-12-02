//! The 32-bit "×33" name hash used throughout the exported data.
//!
//! GameBalance rows carry it as `tHeader.szNameGBIDHash` (the `__raw__` value of a
//! `DT_GBID` reference), and StringList rows carry it as `hLabel`. The hash is
//! case-insensitive: ASCII letters are lowercased before hashing.

/// Hashes `text` like the game data does: `h = h * 33 + byte` over the lowercased
/// ASCII bytes, wrapping at 32 bits.
pub fn name_hash(text: &str) -> u32 {
    text.bytes().fold(0u32, |h, b| {
        h.wrapping_mul(33)
            .wrapping_add(u32::from(b.to_ascii_lowercase()))
    })
}

#[cfg(test)]
mod tests {
    use super::name_hash;

    #[test]
    fn empty_and_single_byte() {
        assert_eq!(name_hash(""), 0);
        assert_eq!(name_hash("a"), 97);
    }

    #[test]
    fn worked_example() {
        // n=110, a=97, m=109, e=101:
        // 110 -> 110*33+97=3727 -> 3727*33+109=123100 -> 123100*33+101=4062401
        assert_eq!(name_hash("name"), 4_062_401);
    }

    #[test]
    fn case_insensitive() {
        assert_eq!(name_hash("Name"), name_hash("NAME"));
        assert_eq!(name_hash("Test_Cellar"), name_hash("test_cellar"));
    }

    #[test]
    fn wraps_at_32_bits() {
        // Long inputs must not panic on overflow and must stay deterministic.
        let long = "x".repeat(10_000);
        assert_eq!(name_hash(&long), name_hash(&long.to_uppercase()));
    }
}
