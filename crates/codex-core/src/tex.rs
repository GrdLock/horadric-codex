//! Texture payload decoding for the map: the block formats Diablo IV uses for colour maps and minimaps.
//!
//! A texture's JSON gives its format (`eTexFormat`), size and mip table (`serTex`). The mips before the
//! first offset that goes back to 0 are in `payload`, the rest in `paylow`. Every row of blocks (or pixels)
//! is padded to a 256-byte pitch. Formats seen so far: 46/47/10 = BC1, 49 = BC3, 41 = BC4 (minimaps, masks),
//! 42 = BC5 (normal maps), 0 = BGRA8. Others aren't decoded; the map falls back to `rgbavalAvgColor`.

use serde::Deserialize;

const PITCH: usize = 256;

/// The parts of a Texture file the decoder needs.
#[derive(Debug, Clone, Deserialize)]
pub struct TextureDoc {
    #[serde(rename = "eTexFormat")]
    pub format: u32,
    #[serde(rename = "dwWidth")]
    pub width: u32,
    #[serde(rename = "dwHeight")]
    pub height: u32,
    #[serde(rename = "serTex", default)]
    pub ser_tex: Vec<SerTex>,
    #[serde(rename = "rgbavalAvgColor", default)]
    pub avg: Option<Rgba>,
    #[serde(rename = "__payloadOverride__", default)]
    pub payload_override: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct SerTex {
    #[serde(rename = "dwOffset")]
    pub offset: u32,
    #[serde(rename = "dwSizeAndFlags")]
    pub size: u32,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct Rgba {
    #[serde(default)]
    pub r: f32,
    #[serde(default)]
    pub g: f32,
    #[serde(default)]
    pub b: f32,
    #[serde(default = "one")]
    pub a: f32,
}

fn one() -> f32 {
    1.0
}

/// Where one mip level lives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mip {
    pub level: usize,
    pub width: u32,
    pub height: u32,
    pub offset: usize,
    pub size: usize,
    /// In `paylow` rather than `payload`.
    pub low: bool,
}

impl TextureDoc {
    /// Mip levels, largest first.
    pub fn mips(&self) -> Vec<Mip> {
        let mut low = false;
        self.ser_tex
            .iter()
            .enumerate()
            .map(|(i, s)| {
                if i > 0 && s.offset == 0 {
                    low = true;
                }
                Mip {
                    level: i,
                    width: (self.width >> i).max(1),
                    height: (self.height >> i).max(1),
                    offset: s.offset as usize,
                    size: s.size as usize,
                    low,
                }
            })
            .collect()
    }

    /// The largest mip no bigger than `max_side` on either side (or the smallest mip).
    pub fn pick(&self, max_side: u32) -> Option<Mip> {
        let mips = self.mips();
        mips.iter()
            .copied()
            .find(|m| m.width.max(m.height) <= max_side)
            .or(mips.last().copied())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Codec {
    Bc1,
    Bc3,
    Bc4,
    Bc5,
    Bgra8,
}

impl Codec {
    pub fn of(format: u32) -> Option<Codec> {
        match format {
            46 | 47 | 10 => Some(Codec::Bc1),
            49 => Some(Codec::Bc3),
            41 => Some(Codec::Bc4),
            42 => Some(Codec::Bc5),
            0 => Some(Codec::Bgra8),
            _ => None,
        }
    }

    fn block_bytes(self) -> usize {
        match self {
            Codec::Bc1 | Codec::Bc4 => 8,
            Codec::Bc3 | Codec::Bc5 => 16,
            Codec::Bgra8 => 4,
        }
    }

    /// Bytes per row of blocks (or pixels) before padding, and the number of rows.
    fn rows(self, width: u32, height: u32) -> (usize, usize) {
        let (w, h) = (width as usize, height as usize);
        match self {
            Codec::Bgra8 => (w * 4, h),
            _ => (w.div_ceil(4) * self.block_bytes(), h.div_ceil(4)),
        }
    }
}

/// Bytes a mip takes with its 256-byte row pitch, or `None` for formats that aren't decoded.
pub fn mip_bytes(format: u32, width: u32, height: u32) -> Option<usize> {
    let codec = Codec::of(format)?;
    let (row, rows) = codec.rows(width, height);
    Some(row.next_multiple_of(PITCH) * rows)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TexError {
    Unsupported(u32),
    Truncated,
}

impl std::fmt::Display for TexError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TexError::Unsupported(n) => write!(f, "texture format {n} isn't decoded"),
            TexError::Truncated => write!(f, "texture data is shorter than its size"),
        }
    }
}

impl std::error::Error for TexError {}

/// An RGBA8 image, rows top to bottom.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Image {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// Decodes one mip. `data` starts at the mip (its `dwOffset` already applied).
pub fn decode(format: u32, width: u32, height: u32, data: &[u8]) -> Result<Image, TexError> {
    let codec = Codec::of(format).ok_or(TexError::Unsupported(format))?;
    let (row, rows) = codec.rows(width, height);
    let pitch = row.next_multiple_of(PITCH);
    // the last row needn't carry its padding
    if rows > 0 && data.len() < pitch * (rows - 1) + row {
        return Err(TexError::Truncated);
    }
    let (w, h) = (width as usize, height as usize);
    let mut rgba = vec![0u8; w * h * 4];
    if codec == Codec::Bgra8 {
        for y in 0..h {
            let src = &data[y * pitch..y * pitch + w * 4];
            let dst = &mut rgba[y * w * 4..(y + 1) * w * 4];
            for (d, s) in dst
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(src.as_chunks::<4>().0)
            {
                *d = [s[2], s[1], s[0], s[3]];
            }
        }
        return Ok(Image {
            width,
            height,
            rgba,
        });
    }
    let bb = codec.block_bytes();
    let mut texels = [[0u8; 4]; 16];
    for by in 0..rows {
        for bx in 0..w.div_ceil(4) {
            let block = &data[by * pitch + bx * bb..by * pitch + (bx + 1) * bb];
            match codec {
                Codec::Bc1 => bc1(block, &mut texels, true),
                Codec::Bc3 => {
                    bc1(&block[8..], &mut texels, false);
                    let mut a = [0u8; 16];
                    bc4(&block[..8], &mut a);
                    for (t, a) in texels.iter_mut().zip(a) {
                        t[3] = a;
                    }
                }
                Codec::Bc4 => {
                    let mut v = [0u8; 16];
                    bc4(block, &mut v);
                    for (t, v) in texels.iter_mut().zip(v) {
                        *t = [v, v, v, 255];
                    }
                }
                Codec::Bc5 => {
                    let (mut r, mut g) = ([0u8; 16], [0u8; 16]);
                    bc4(&block[..8], &mut r);
                    bc4(&block[8..], &mut g);
                    for i in 0..16 {
                        let (x, y) = (f32::from(r[i]) / 127.5 - 1.0, f32::from(g[i]) / 127.5 - 1.0);
                        let z = (1.0 - x * x - y * y).max(0.0).sqrt();
                        texels[i] = [r[i], g[i], ((z * 0.5 + 0.5) * 255.0).round() as u8, 255];
                    }
                }
                Codec::Bgra8 => unreachable!(),
            }
            for (i, t) in texels.iter().enumerate() {
                let (x, y) = (bx * 4 + i % 4, by * 4 + i / 4);
                if x < w && y < h {
                    let at = (y * w + x) * 4;
                    rgba[at..at + 4].copy_from_slice(t);
                }
            }
        }
    }
    Ok(Image {
        width,
        height,
        rgba,
    })
}

fn rgb565(c: u16) -> [i32; 3] {
    let r = i32::from((c >> 11) & 31);
    let g = i32::from((c >> 5) & 63);
    let b = i32::from(c & 31);
    [
        (r << 3) | (r >> 2),
        (g << 2) | (g >> 4),
        (b << 3) | (b >> 2),
    ]
}

/// BC1 colour block. `punch` allows the 3-colour mode's transparent texel (BC3 colour blocks never use it).
fn bc1(block: &[u8], out: &mut [[u8; 4]; 16], punch: bool) {
    let c0 = u16::from_le_bytes([block[0], block[1]]);
    let c1 = u16::from_le_bytes([block[2], block[3]]);
    let (p0, p1) = (rgb565(c0), rgb565(c1));
    let mix = |a: i32, b: i32, wa: i32, wb: i32| ((a * wa + b * wb) / (wa + wb)) as u8;
    let mut pal = [[0u8; 4]; 4];
    for k in 0..3 {
        pal[0][k] = p0[k] as u8;
        pal[1][k] = p1[k] as u8;
        if c0 > c1 || !punch {
            pal[2][k] = mix(p0[k], p1[k], 2, 1);
            pal[3][k] = mix(p0[k], p1[k], 1, 2);
        } else {
            pal[2][k] = mix(p0[k], p1[k], 1, 1);
        }
    }
    pal[0][3] = 255;
    pal[1][3] = 255;
    pal[2][3] = 255;
    pal[3][3] = if c0 > c1 || !punch { 255 } else { 0 };
    let bits = u32::from_le_bytes([block[4], block[5], block[6], block[7]]);
    for (i, t) in out.iter_mut().enumerate() {
        *t = pal[((bits >> (2 * i)) & 3) as usize];
    }
}

/// BC4 single-channel block (also BC3's alpha and each BC5 channel).
fn bc4(block: &[u8], out: &mut [u8; 16]) {
    let (a0, a1) = (i32::from(block[0]), i32::from(block[1]));
    let mut pal = [0u8; 8];
    pal[0] = a0 as u8;
    pal[1] = a1 as u8;
    for k in 2..8i32 {
        pal[k as usize] = if a0 > a1 {
            (((8 - k) * a0 + (k - 1) * a1) / 7) as u8
        } else if k < 6 {
            (((6 - k) * a0 + (k - 1) * a1) / 5) as u8
        } else if k == 6 {
            0
        } else {
            255
        };
    }
    let mut bits = 0u64;
    for (i, b) in block[2..8].iter().enumerate() {
        bits |= u64::from(*b) << (8 * i);
    }
    for (i, v) in out.iter_mut().enumerate() {
        *v = pal[((bits >> (3 * i)) & 7) as usize];
    }
}

/// How far the image's mean colour is from the stored average (max channel difference), taking the better
/// of reading the average as sRGB or as linear. Used as an automatic check of the decoders.
pub fn avg_error(img: &Image, avg: Rgba) -> f32 {
    // sums of sRGB and linear values, plain and weighted by alpha (cut-out texels are often black)
    let (mut s, mut l, mut sa, mut la) = ([0f64; 3], [0f64; 3], [0f64; 3], [0f64; 3]);
    let mut alpha = 0f64;
    for px in img.rgba.as_chunks::<4>().0 {
        let a = f64::from(px[3]) / 255.0;
        alpha += a;
        for k in 0..3 {
            let v = f64::from(px[k]) / 255.0;
            let lin = if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            };
            s[k] += v;
            l[k] += lin;
            sa[k] += v * a;
            la[k] += lin * a;
        }
    }
    let n = (img.rgba.len() / 4).max(1) as f64;
    let want = [f64::from(avg.r), f64::from(avg.g), f64::from(avg.b)];
    let err = |sum: [f64; 3], n: f64| {
        (0..3)
            .map(|k| (sum[k] / n - want[k]).abs())
            .fold(0.0, f64::max)
    };
    let mut best = err(s, n).min(err(l, n));
    if alpha > 0.0 {
        best = best.min(err(sa, alpha)).min(err(la, alpha));
    }
    best as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn padded(blocks_per_row: &[&[u8]]) -> Vec<u8> {
        let mut out = Vec::new();
        for row in blocks_per_row {
            let mut r = row.to_vec();
            r.resize(r.len().next_multiple_of(PITCH), 0);
            out.extend(r);
        }
        out
    }

    #[test]
    fn bc1_solid_and_punch_through() {
        // c0 = pure red (0xF800) > c1 = pure blue (0x001F): 4-colour mode; all texels index 0, then 1
        let mut block = vec![0x00, 0xF8, 0x1F, 0x00, 0, 0, 0, 0];
        let img = decode(46, 4, 4, &padded(&[&block])).unwrap();
        assert_eq!(&img.rgba[..4], &[255, 0, 0, 255]);
        block[4..8].copy_from_slice(&[0x55; 4]);
        let img = decode(46, 4, 4, &padded(&[&block])).unwrap();
        assert_eq!(&img.rgba[..4], &[0, 0, 255, 255]);
        // c0 < c1: 3-colour mode, index 3 is transparent black
        let block = [0x1F, 0x00, 0x00, 0xF8, 0xFF, 0xFF, 0xFF, 0xFF];
        let img = decode(47, 4, 4, &padded(&[&block])).unwrap();
        assert_eq!(&img.rgba[..4], &[0, 0, 0, 0]);
    }

    #[test]
    fn bc4_ramp_and_partial_blocks() {
        // a0 = 255, a1 = 0, eight-value mode; texel 0 index 0 (255), texel 1 index 1 (0), texel 2 index 2
        let block = [255, 0, 0b10_001_000, 0, 0, 0, 0, 0];
        let img = decode(41, 4, 4, &padded(&[&block])).unwrap();
        assert_eq!(img.rgba[0], 255);
        assert_eq!(img.rgba[4], 0);
        assert_eq!(img.rgba[8], (6 * 255 / 7) as u8);
        // a 2x2 mip still takes one block
        let img = decode(41, 2, 2, &padded(&[&block])).unwrap();
        assert_eq!(img.rgba.len(), 16);
    }

    #[test]
    fn bc3_alpha_and_pitch() {
        // two blocks per row, two rows: 8x8; the second row starts after the 256-byte pitch
        let mut b = [0u8; 16];
        b[0] = 128; // alpha 128 everywhere (a0 = a1 = 128, all indices 0)
        b[1] = 128;
        b[8..10].copy_from_slice(&0xFFFFu16.to_le_bytes()); // white
        let row: Vec<u8> = [b, b].concat();
        let mut b2 = b;
        b2[8..10].copy_from_slice(&0u16.to_le_bytes()); // black
        let row2: Vec<u8> = [b2, b2].concat();
        let img = decode(49, 8, 8, &padded(&[&row, &row2])).unwrap();
        assert_eq!(&img.rgba[..4], &[255, 255, 255, 128]);
        let at = (4 * 8) * 4;
        assert_eq!(&img.rgba[at..at + 4], &[0, 0, 0, 128]);
        assert_eq!(mip_bytes(49, 8, 8), Some(512));
    }

    #[test]
    fn bgra_rows_and_errors() {
        let mut data = vec![0u8; PITCH * 2];
        data[..4].copy_from_slice(&[1, 2, 3, 4]);
        data[PITCH..PITCH + 4].copy_from_slice(&[5, 6, 7, 8]);
        let img = decode(0, 1, 2, &data).unwrap();
        assert_eq!(img.rgba, [3, 2, 1, 4, 7, 6, 5, 8]);
        assert_eq!(decode(12, 4, 4, &data), Err(TexError::Unsupported(12)));
        assert_eq!(decode(49, 8, 8, &data[..100]), Err(TexError::Truncated));
    }

    #[test]
    fn mips_split_between_payload_and_paylow() {
        let doc: TextureDoc = serde_json::from_str(
            r#"{"eTexFormat":46,"dwWidth":1024,"dwHeight":512,
                "serTex":[{"dwOffset":0,"dwSizeAndFlags":1},{"dwOffset":0,"dwSizeAndFlags":1},
                          {"dwOffset":65536,"dwSizeAndFlags":1}],
                "rgbavalAvgColor":{"r":0.5,"g":0.5,"b":0.5,"a":1}}"#,
        )
        .unwrap();
        let mips = doc.mips();
        assert!(!mips[0].low && mips[1].low && mips[2].low);
        assert_eq!((mips[2].width, mips[2].height), (256, 128));
        assert_eq!(doc.pick(512).unwrap().level, 1);
        assert_eq!(doc.pick(16).unwrap().level, 2);
    }

    #[test]
    fn average_colour_check() {
        let img = Image {
            width: 1,
            height: 1,
            rgba: vec![188, 188, 188, 255],
        };
        // 188/255 = 0.737 in sRGB, about 0.5 linear
        let avg = Rgba {
            r: 0.5,
            g: 0.5,
            b: 0.5,
            a: 1.0,
        };
        assert!(avg_error(&img, avg) < 0.01);
    }
}
