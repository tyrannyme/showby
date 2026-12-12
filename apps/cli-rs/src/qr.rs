// Pairing links always use QR byte mode, medium error correction, and a
// four-module quiet zone. Two rows share one terminal line.
use crate::{Exit, Result};

type Grid = Vec<Vec<bool>>;

// QR versions 1 through 40 at level M. Each block has this many check bytes.
const BLOCKS: [usize; 40] = [
    1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25,
    26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
];
const CHECK: [usize; 40] = [
    10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28,
    28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
];

pub fn draw(url: &str) -> Result<String> {
    for version in 1..=40 {
        let mut frame = Frame::new(version);
        let slots = frame.slots();
        let blocks = BLOCKS[version - 1];
        let check = CHECK[version - 1];
        let capacity = slots.len() / 8 - check * blocks;
        let header = if version < 10 { 2 } else { 3 };
        if url.len() + header > capacity {
            continue;
        }
        let data = encode(url.as_bytes(), header, capacity);
        let stream = interleave(&data, blocks, check);
        let mut best = usize::MAX;
        let mut result = String::new();
        for mask in 0..8 {
            frame.format(mask);
            for (i, &(x, y)) in slots.iter().enumerate() {
                let byte = stream.get(i / 8).copied().unwrap_or(0);
                frame.dark[y][x] = (byte >> (7 - i % 8) & 1 == 1) ^ invert(mask, x, y);
            }
            let score = penalty(&frame.dark);
            if score < best {
                best = score;
                result = terminal(&frame.dark);
            }
        }
        return Ok(result);
    }
    Err(Exit::error("showby signin failed: Data too long"))
}

fn encode(data: &[u8], header: usize, capacity: usize) -> Vec<u8> {
    // Mode 0100, 8 or 16 bits of length, bytes, then a four-bit terminator.
    let mut words = Vec::with_capacity(capacity);
    let length = data.len();
    if header == 3 {
        words.push(0x40 | (length >> 12) as u8);
        words.push((length >> 4) as u8);
    } else {
        words.push(0x40 | (length >> 4) as u8);
    }
    let mut high = (length as u8) << 4;
    for &byte in data {
        words.push(high | byte >> 4);
        high = byte << 4;
    }
    words.push(high);
    words.extend(
        [0xec, 0x11]
            .into_iter()
            .cycle()
            .take(capacity - words.len()),
    );
    words
}

// Multiplication in the QR Reed-Solomon field, modulo x^8 + x^4 + x^3 + x^2 + 1.
fn multiply(mut x: u8, mut y: u8) -> u8 {
    let mut product = 0;
    while y != 0 {
        if y & 1 != 0 {
            product ^= x;
        }
        x = (x << 1) ^ if x & 128 != 0 { 0x1d } else { 0 };
        y >>= 1;
    }
    product
}

fn interleave(data: &[u8], blocks: usize, check: usize) -> Vec<u8> {
    let mut generator = vec![1];
    let mut root = 1;
    for _ in 0..check {
        generator.push(0);
        for i in (1..generator.len()).rev() {
            generator[i] ^= multiply(generator[i - 1], root);
        }
        root = multiply(root, 2);
    }
    let mut chunks = Vec::new();
    let mut parity = Vec::new();
    let mut rest = data;
    for i in 0..blocks {
        let extra = usize::from(i >= blocks - data.len() % blocks);
        let (chunk, next) = rest.split_at(data.len() / blocks + extra);
        rest = next;
        chunks.push(chunk);
        let mut remainder = vec![0; check];
        for &byte in chunk {
            let factor = byte ^ remainder[0];
            remainder.rotate_left(1);
            remainder[check - 1] = 0;
            for (r, &g) in remainder.iter_mut().zip(&generator[1..]) {
                *r ^= multiply(g, factor);
            }
        }
        parity.push(remainder);
    }
    let mut stream = Vec::new();
    for i in 0..data.len().div_ceil(blocks) {
        stream.extend(chunks.iter().filter_map(|chunk| chunk.get(i)));
    }
    for i in 0..check {
        stream.extend(parity.iter().map(|block| block[i]));
    }
    stream
}

struct Frame {
    dark: Grid,
    fixed: Grid,
}

fn protected(data: usize, degree: usize, polynomial: usize) -> usize {
    let mut bits = data << degree;
    for i in (0..6).rev() {
        if bits & (1 << (i + degree)) != 0 {
            bits ^= polynomial << i;
        }
    }
    (data << degree) | bits
}

impl Frame {
    fn mark(&mut self, x: usize, y: usize, dark: bool) {
        self.dark[y][x] = dark;
        self.fixed[y][x] = true;
    }

    fn new(version: usize) -> Self {
        let n = version * 4 + 17;
        let dark = vec![vec![false; n]; n];
        let mut frame = Self {
            fixed: dark.clone(),
            dark,
        };
        for i in 0..n {
            frame.mark(6, i, i % 2 == 0);
            frame.mark(i, 6, i % 2 == 0);
        }
        for (cx, cy) in [(3, 3), (3, n - 4), (n - 4, 3)] {
            for x in cx.saturating_sub(4)..=(cx + 4).min(n - 1) {
                for y in cy.saturating_sub(4)..=(cy + 4).min(n - 1) {
                    let radius = x.abs_diff(cx).max(y.abs_diff(cy));
                    frame.mark(x, y, radius != 2 && radius != 4);
                }
            }
        }
        if version > 1 {
            let intervals = version / 7 + 1;
            let step = if version == 32 {
                26
            } else {
                (2 * version + 2).div_ceil(intervals) * 2
            };
            let mut centers = vec![6];
            centers.extend((0..intervals).map(|i| n - 7 - i * step));
            for &cx in &centers {
                for &cy in &centers {
                    if (cx == 6 && (cy == 6 || cy == n - 7)) || (cy == 6 && cx == n - 7) {
                        continue;
                    }
                    for x in cx - 2..=cx + 2 {
                        for y in cy - 2..=cy + 2 {
                            frame.mark(x, y, x.abs_diff(cx).max(y.abs_diff(cy)) != 1);
                        }
                    }
                }
            }
        }
        if version >= 7 {
            let bits = protected(version, 12, 0x1f25);
            for i in 0..18 {
                let x = n - 11 + i % 3;
                let bit = (bits >> i) & 1 != 0;
                frame.mark(x, i / 3, bit);
                frame.mark(i / 3, x, bit);
            }
        }
        frame.format(0);
        frame
    }

    fn format(&mut self, mask: usize) {
        let n = self.dark.len();
        let bits = protected(mask, 10, 0x537) ^ 0x5412;
        let corner = [0, 1, 2, 3, 4, 5, 7, 8];
        for (i, &pos) in corner.iter().enumerate() {
            let low = bits & (1 << i) != 0;
            let high = bits & (1 << (14 - i)) != 0;
            self.mark(8, pos, low);
            self.mark(n - 1 - i, 8, low);
            self.mark(pos, 8, high);
            self.mark(8, n - 1 - i, high);
        }
        self.mark(8, n - 8, true);
    }

    // Traverse pairs of columns from right to left, skipping the timing column.
    fn slots(&self) -> Vec<(usize, usize)> {
        let n = self.dark.len();
        let mut slots = Vec::new();
        let mut right = n - 1;
        let mut up = true;
        while right > 0 {
            if right == 6 {
                right -= 1;
            }
            for row in 0..n {
                let y = if up { n - row - 1 } else { row };
                for x in [right, right - 1] {
                    if !self.fixed[y][x] {
                        slots.push((x, y));
                    }
                }
            }
            up = !up;
            right = right.saturating_sub(2);
        }
        slots
    }
}

fn invert(mask: usize, x: usize, y: usize) -> bool {
    match mask {
        0 => (x + y).is_multiple_of(2),
        1 => y.is_multiple_of(2),
        2 => x.is_multiple_of(3),
        3 => (x + y).is_multiple_of(3),
        4 => (x / 3 + y / 2).is_multiple_of(2),
        5 => (x * y).is_multiple_of(6),
        6 => (x * y % 2 + x * y % 3).is_multiple_of(2),
        _ => (x + y + x * y % 3).is_multiple_of(2),
    }
}

fn line_penalty(line: impl Iterator<Item = bool>, size: usize) -> usize {
    let mut runs = vec![0_usize];
    for dark in line {
        if dark == runs.len().is_multiple_of(2) {
            *runs.last_mut().unwrap() += 1;
        } else {
            runs.push(1);
        }
    }
    let mut score = runs
        .iter()
        .filter(|&&n| n >= 5)
        .map(|n| n - 2)
        .sum::<usize>();
    // Penalize the finder ratio 1:1:3:1:1 with four units of light on either side.
    if runs.len().is_multiple_of(2) {
        runs.push(0);
    }
    runs[0] += size;
    *runs.last_mut().unwrap() += size;
    for r in runs.windows(7).step_by(2) {
        let u = r[1];
        if r[2..6] == [u, 3 * u, u, u] {
            if r[0] >= 4 * u && r[6] >= u {
                score += 40;
            }
            if r[6] >= 4 * u && r[0] >= u {
                score += 40;
            }
        }
    }
    score
}

fn penalty(grid: &Grid) -> usize {
    let n = grid.len();
    let dark = grid.iter().flatten().filter(|&&bit| bit).count();
    let mut score = 10 * (((dark * 20).abs_diff(n * n * 10) - 1) / (n * n));
    for i in 0..n {
        score += line_penalty(grid[i].iter().copied(), n);
        score += line_penalty(grid.iter().map(|row| row[i]), n);
    }
    for rows in grid.windows(2) {
        for x in 1..n {
            let a = rows[0][x];
            if a == rows[1][x] && a == rows[0][x - 1] && a == rows[1][x - 1] {
                score += 3;
            }
        }
    }
    score
}

fn terminal(grid: &Grid) -> String {
    let size = grid.len() + 8;
    let dark =
        |x: usize, y: usize| x >= 4 && y >= 4 && x < size - 4 && y < size - 4 && grid[y - 4][x - 4];
    let mut lines = Vec::new();
    for y in (0..size).step_by(2) {
        let mut line = String::from("\x1b[30;107m");
        for x in 0..size {
            line.push(match (dark(x, y), dark(x, y + 1)) {
                (true, true) => '█',
                (true, false) => '▀',
                (false, true) => '▄',
                _ => ' ',
            });
        }
        line.push_str("\x1b[0m");
        lines.push(line);
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn medium_capacity_and_byte_headers() {
        for (bytes, size) in [(14, 21), (15, 25), (180, 53), (181, 57), (2331, 177)] {
            let result = draw(&"a".repeat(bytes)).unwrap();
            assert_eq!(result.lines().count(), (size + 9) / 2);
        }
        assert!(draw(&"a".repeat(2332)).is_err());
    }
}
