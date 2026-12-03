//! The table-of-contents files at the top of the `base` mount, read the way parse.js reads them, and the helper
//! JSON files it writes from them.

use std::collections::HashMap;

use anyhow::{Result, bail};
use serde_json::Value;

use super::js;

fn u32_at(b: &[u8], at: usize) -> Result<u32> {
    match b.get(at..at + 4) {
        Some(s) => Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]])),
        None => bail!("table of contents ends early (offset {at})"),
    }
}

fn i32_at(b: &[u8], at: usize) -> Result<i32> {
    u32_at(b, at).map(|v| v as i32)
}

/// `CoreTOC.dat`: every SNO's name and group, and each group's format hash.
#[derive(Debug, Default)]
pub struct Toc {
    /// Group → format hash (groups 1 and up).
    pub format_hashes: HashMap<i64, u32>,
    /// SNO → (name, group).
    pub flat: HashMap<i64, (String, i64)>,
    /// (group, SNO, name) in file order, for CoreTOC.dat.json.
    pub entries: Vec<(i64, i64, String)>,
    /// SNO → [i32, hex] (CoreTOCReplacedSnosMapping.dat).
    pub replaced: HashMap<i64, (i64, String)>,
    replaced_order: Vec<i64>,
    /// SNO → [group, key] (EncryptedSNOs.dat).
    pub encrypted: HashMap<i64, (i64, String)>,
    encrypted_order: Vec<i64>,
    /// `base/payload/<Dir>/<Name>.<ext>` → the file it shares its payload with, in file order.
    pub shared_payloads: Vec<(String, String)>,
    shared_index: HashMap<String, usize>,
}

fn c_name(b: &[u8], at: usize) -> String {
    let end = (at..(at + 256).min(b.len()))
        .find(|&i| b[i] == 0)
        .unwrap_or((at + 256).min(b.len()));
    js::trim(&js::utf8(b.get(at..end).unwrap_or(&[]))).to_owned()
}

impl Toc {
    pub fn parse(file: &[u8]) -> Result<Toc> {
        let mut toc = Toc::default();
        let mut toc_offset = 4usize;
        let mut new_format = false;
        let mut groups = u32_at(file, 0)? as usize;
        if groups == 0xbcde_6611 {
            new_format = true;
            toc_offset = 8;
            groups = u32_at(file, 4)? as usize;
        }
        if groups > 100_000 {
            bail!("CoreTOC.dat lists {groups} groups; the format changed");
        }
        let counts: Vec<u32> = (0..groups)
            .map(|c| u32_at(file, toc_offset + 4 * c))
            .collect::<Result<_>>()?;
        let offsets: Vec<u32> = (0..groups)
            .map(|c| u32_at(file, toc_offset + 4 * groups + 4 * c))
            .collect::<Result<_>>()?;
        let formats: Vec<u32> = (0..groups)
            .map(|c| u32_at(file, toc_offset + 12 * groups + 4 * c))
            .collect::<Result<_>>()?;
        let data_start =
            (if new_format { 12 } else { 8 }) + (if new_format { 16 } else { 12 }) * groups;
        for (c, &fh) in formats.iter().enumerate().skip(1) {
            toc.format_hashes.insert(c as i64, fh);
        }
        for c in 0..groups {
            let base = data_start + offsets[c] as usize;
            let names = base + 12 * counts[c] as usize;
            for i in 0..counts[c] as usize {
                let at = base + 12 * i;
                let group = i64::from(i32_at(file, at)?);
                let sno = i64::from(i32_at(file, at + 4)?);
                let p = i32_at(file, at + 8)? as i64 + names as i64;
                let name = c_name(file, p.max(0) as usize);
                toc.flat.insert(sno, (name.clone(), group));
                toc.entries.push((group, sno, name));
            }
        }
        Ok(toc)
    }

    /// `CoreTOCReplacedSnosMapping.dat`.
    pub fn read_replaced(&mut self, file: &[u8]) -> Result<()> {
        let n = u32_at(file, 4)? as usize;
        for i in 0..n {
            let at = 8 + i * 24;
            let sno = i64::from(i32_at(file, at + 4)?);
            let unk0 = i32_at(file, at + 16)?;
            let unk1 = i32_at(file, at + 20)?;
            let first = i64::from(i32_at(file, at)?);
            let hex = crate::casc::hex(file.get(at + 8..at + 16).unwrap_or(&[]));
            if unk0 != -1 || unk1 != 0 {
                bail!("CoreTOCReplacedSnosMapping.dat has unexpected data (entry {i})");
            }
            if self.replaced.insert(sno, (first, hex)).is_some() {
                bail!("CoreTOCReplacedSnosMapping.dat replaces SNO {sno} twice");
            }
            self.replaced_order.push(sno);
        }
        Ok(())
    }

    /// `EncryptedSNOs.dat`.
    pub fn read_encrypted(&mut self, file: &[u8]) -> Result<()> {
        let n = u32_at(file, 4)? as usize;
        for i in 0..n {
            let at = 8 + i * 16;
            let group = i64::from(i32_at(file, at)?);
            let sno = i64::from(i32_at(file, at + 4)?);
            let hex = crate::casc::hex(file.get(at + 8..at + 16).unwrap_or(&[]));
            self.encrypted.insert(sno, (group, hex));
            self.encrypted_order.push(sno);
        }
        Ok(())
    }

    /// `CoreTOCSharedPayloadsMapping.dat`: payload names use the group names of snoFileInfo.json.
    pub fn read_shared_payloads(
        &mut self,
        file: &[u8],
        file_info: &HashMap<i64, (String, String)>,
    ) -> Result<()> {
        let n = u32_at(file, 4)? as usize;
        for i in 0..n {
            let src = i64::from(u32_at(file, 8 + i * 8)?);
            let dst = i64::from(u32_at(file, 12 + i * 8)?);
            let (Some((sname, sgroup)), Some((dname, dgroup))) =
                (self.flat.get(&src), self.flat.get(&dst))
            else {
                continue;
            };
            let (Some((sdir, sext)), Some((ddir, dext))) =
                (file_info.get(sgroup), file_info.get(dgroup))
            else {
                // parse.js would fail here; d4data's tables always have both
                bail!(
                    "CoreTOCSharedPayloadsMapping.dat names a group snoFileInfo.json doesn't know"
                );
            };
            let key = format!("base/payload/{sdir}/{sname}.{sext}");
            let value = format!("base/payload/{ddir}/{dname}.{dext}");
            match self.shared_index.get(&key) {
                Some(&at) => self.shared_payloads[at].1 = value,
                None => {
                    self.shared_index
                        .insert(key.clone(), self.shared_payloads.len());
                    self.shared_payloads.push((key, value));
                }
            }
        }
        Ok(())
    }

    pub fn shared_payload(&self, payload_name: &str) -> Option<&str> {
        self.shared_index
            .get(payload_name)
            .map(|&i| self.shared_payloads[i].1.as_str())
    }

    /// `json/base/CoreTOC.dat.json`: group → SNO → name.
    pub fn toc_json(&self) -> Vec<u8> {
        let mut by_group: HashMap<i64, Vec<(i64, &str)>> = HashMap::new();
        let mut group_order = Vec::new();
        for (g, sno, name) in &self.entries {
            group_order.push(*g);
            by_group.entry(*g).or_default().push((*sno, name));
        }
        let mut out = serde_json::Map::new();
        for g in js::key_order(group_order) {
            let list = &by_group[&g];
            let mut last: HashMap<i64, &str> = HashMap::new();
            for (sno, name) in list {
                last.insert(*sno, name);
            }
            let mut inner = serde_json::Map::new();
            for sno in js::key_order(list.iter().map(|(s, _)| *s)) {
                inner.insert(sno.to_string(), Value::from(last[&sno]));
            }
            out.insert(g.to_string(), Value::Object(inner));
        }
        super::pretty(&Value::Object(out))
    }

    /// `json/CoreTOC_flat.json`: SNO → [name, group].
    pub fn flat_json(&self) -> Vec<u8> {
        let mut out = serde_json::Map::new();
        for sno in js::key_order(self.entries.iter().map(|(_, s, _)| *s)) {
            let (name, group) = &self.flat[&sno];
            out.insert(
                sno.to_string(),
                Value::Array(vec![Value::from(name.as_str()), Value::from(*group)]),
            );
        }
        super::pretty(&Value::Object(out))
    }

    pub fn replaced_json(&self) -> Vec<u8> {
        let mut out = serde_json::Map::new();
        for sno in js::key_order(self.replaced_order.iter().copied()) {
            let (first, hex) = &self.replaced[&sno];
            out.insert(
                sno.to_string(),
                Value::Array(vec![Value::from(*first), Value::from(hex.as_str())]),
            );
        }
        super::pretty(&Value::Object(out))
    }

    pub fn encrypted_json(&self) -> Vec<u8> {
        let mut out = serde_json::Map::new();
        for sno in js::key_order(self.encrypted_order.iter().copied()) {
            let (group, hex) = &self.encrypted[&sno];
            out.insert(
                sno.to_string(),
                Value::Array(vec![Value::from(*group), Value::from(hex.as_str())]),
            );
        }
        super::pretty(&Value::Object(out))
    }

    pub fn shared_payloads_json(&self) -> Vec<u8> {
        let mut out = serde_json::Map::new();
        for (k, v) in &self.shared_payloads {
            out.insert(k.clone(), Value::from(v.as_str()));
        }
        super::pretty(&Value::Object(out))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A new-format CoreTOC with two groups (0 empty, 1 with two invented SNOs).
    fn synthetic_toc() -> Vec<u8> {
        let groups = 2u32;
        let mut f = Vec::new();
        f.extend_from_slice(&0xbcde_6611u32.to_le_bytes());
        f.extend_from_slice(&groups.to_le_bytes());
        // counts, offsets, unknown, format hashes
        for v in [0u32, 2, 0, 0, 0, 0, 0, 0xABCD] {
            f.extend_from_slice(&v.to_le_bytes());
        }
        f.extend_from_slice(&[0u8; 4]); // data_start = 12 + 16 * groups
        assert_eq!(f.len(), 12 + 16 * groups as usize);
        let names = b"Test_B\0 Test_A \0";
        for (sno, name_at) in [(9002i32, 0i32), (9001, 7)] {
            f.extend_from_slice(&1i32.to_le_bytes());
            f.extend_from_slice(&sno.to_le_bytes());
            f.extend_from_slice(&name_at.to_le_bytes());
        }
        f.extend_from_slice(names);
        f
    }

    #[test]
    fn reads_the_toc() {
        let toc = Toc::parse(&synthetic_toc()).unwrap();
        assert_eq!(toc.format_hashes.get(&1), Some(&0xABCD));
        assert_eq!(toc.flat.get(&9001), Some(&("Test_A".to_owned(), 1)));
        assert_eq!(toc.flat.get(&9002), Some(&("Test_B".to_owned(), 1)));
        assert_eq!(
            String::from_utf8(toc.flat_json()).unwrap(),
            "{\n \"9001\": [\n  \"Test_A\",\n  1\n ],\n \"9002\": [\n  \"Test_B\",\n  1\n ]\n}"
        );
        assert_eq!(
            String::from_utf8(toc.toc_json()).unwrap(),
            "{\n \"1\": {\n  \"9001\": \"Test_A\",\n  \"9002\": \"Test_B\"\n }\n}"
        );
    }
}
