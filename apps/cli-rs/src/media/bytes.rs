// Byte access for the probe. A View reads numbers out of a byte slice and gives None past its
// end, as the reference's DataView throws; a Reader reads slices of the file and keeps them, so
// many small reads near each other cost one read, and returns what a kept slice holds as the
// reference does. Positions are f64, as the reference's numbers are.
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
};

/// The smallest read sent to the file. Box and element headers are tiny.
const MIN_READ: f64 = 4096.;

#[derive(Clone, Default)]
pub struct View(pub Vec<u8>);

fn at(o: f64) -> Option<usize> {
    (o >= 0. && o.fract() == 0.).then_some(o as usize)
}

impl View {
    pub fn len(&self) -> f64 {
        self.0.len() as f64
    }
    fn take<const N: usize>(&self, o: f64) -> Option<[u8; N]> {
        let o = at(o)?;
        self.0.get(o..o.checked_add(N)?)?.try_into().ok()
    }
    pub fn u8(&self, o: f64) -> Option<u32> {
        Some(self.take::<1>(o)?[0].into())
    }
    pub fn u16(&self, o: f64, le: bool) -> Option<u32> {
        let b = self.take(o)?;
        Some(
            (if le {
                u16::from_le_bytes(b)
            } else {
                u16::from_be_bytes(b)
            })
            .into(),
        )
    }
    pub fn u32(&self, o: f64, le: bool) -> Option<u32> {
        let b = self.take(o)?;
        Some(if le {
            u32::from_le_bytes(b)
        } else {
            u32::from_be_bytes(b)
        })
    }
    /// An unsigned 64-bit number. Exact up to 2^53.
    pub fn u64(&self, o: f64, le: bool) -> Option<f64> {
        let a = f64::from(self.u32(o, le)?);
        let b = f64::from(self.u32(o + 4., le)?);
        Some(if le {
            b * 2f64.powi(32) + a
        } else {
            a * 2f64.powi(32) + b
        })
    }
    pub fn f32(&self, o: f64) -> Option<f64> {
        Some(f32::from_be_bytes(self.take(o)?).into())
    }
    pub fn f64(&self, o: f64) -> Option<f64> {
        Some(f64::from_be_bytes(self.take(o)?))
    }
    /// `n` bytes as Latin-1 text, or None when they run past the end.
    pub fn ascii(&self, o: f64, n: f64) -> Option<String> {
        if o < 0. || o + n > self.len() {
            return None;
        }
        let (o, n) = (at(o)?, at(n)?);
        Some(self.0[o..o + n].iter().map(|&b| char::from(b)).collect())
    }
    /// True when the bytes at `o` spell `text`.
    pub fn is(&self, o: f64, text: &[u8]) -> bool {
        at(o).and_then(|o| self.0.get(o..o + text.len())) == Some(text)
    }
    pub fn sub(&self, o: f64, n: f64) -> View {
        let start = o.min(self.len()).max(0.);
        let end = self.len().min(start + n.max(0.));
        View(self.0[start as usize..end.max(start) as usize].to_vec())
    }
}

pub struct Reader<'a> {
    pub size: f64,
    file: &'a File,
    chunks: Vec<(f64, Vec<u8>)>,
}

impl<'a> Reader<'a> {
    pub fn new(file: &'a File, size: u64) -> Self {
        Self {
            size: size as f64,
            file,
            chunks: vec![],
        }
    }

    fn fetch(&self, offset: f64, length: f64) -> Vec<u8> {
        let mut out = vec![];
        let mut file = self.file;
        if file.seek(SeekFrom::Start(offset as u64)).is_ok() {
            let _ = file.take(length as u64).read_to_end(&mut out);
        }
        out
    }

    pub fn read(&mut self, offset: f64, length: f64) -> View {
        self.read_least(offset, length, length)
    }

    /// Up to `length` bytes from `offset`; fewer at the end of the file. With `at_least`, a kept
    /// slice holding that many bytes from `offset` is enough.
    pub fn read_least(&mut self, offset: f64, length: f64, at_least: f64) -> View {
        let offset = offset.floor();
        let length = length.floor().min(self.size - offset);
        // NaN fails both, as it does in the reference.
        if offset.is_nan() || offset < 0. || length.is_nan() || length <= 0. {
            return View::default();
        }
        let need = at_least.min(length);
        let mut prefix: Option<Vec<u8>> = None;
        for (start, bytes) in &self.chunks {
            let end = start + bytes.len() as f64;
            if offset < *start || offset >= end {
                continue;
            }
            let kept =
                &bytes[(offset - start) as usize..(end.min(offset + length) - start) as usize];
            if kept.len() as f64 >= need {
                return View(kept.to_vec());
            }
            if prefix.as_ref().is_none_or(|p| kept.len() > p.len()) {
                prefix = Some(kept.to_vec());
            }
        }
        // Read only what is not kept already.
        let from = offset + prefix.as_ref().map_or(0., |p| p.len() as f64);
        let want = (offset + length - from).max(MIN_READ).min(self.size - from);
        let bytes = self.fetch(from, want);
        let fresh = bytes[..(offset + length - from).min(bytes.len() as f64) as usize].to_vec();
        self.chunks.push((from, bytes));
        match prefix {
            None => View(fresh),
            Some(mut joined) => {
                joined.extend(fresh);
                View(joined)
            }
        }
    }
}
