// Whether a PNG is invisible: alpha 0 in every pixel, as a game screenshot that kept an unused
// framebuffer alpha is. It undoes the row filters only as far as the first visible pixel.

/// Larger pictures are not checked: inflating one would take too long and too much memory.
const MAX_PIXELS: f64 = 40_000_000.;

fn u32_at(png: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(png.get(at..at + 4)?.try_into().ok()?))
}

/// True only when sure: an interlaced, unusual or malformed PNG counts as visible.
pub fn fully_transparent(png: &[u8]) -> bool {
    check(png).unwrap_or(false)
}

fn check(png: &[u8]) -> Option<bool> {
    if png.len() < 33 || u32_at(png, 0)? != 0x89504e47 || &png[12..16] != b"IHDR" {
        return Some(false);
    }
    let width = u32_at(png, 16)? as usize;
    let height = u32_at(png, 20)? as usize;
    let (depth, color, interlace) = (png[24], png[25], png[28]);
    let pixels = width as f64 * height as f64;
    if interlace != 0 || pixels == 0. || pixels > MAX_PIXELS {
        return Some(false);
    }

    let mut data = vec![];
    let mut palette = 0.;
    let mut alphas: Option<&[u8]> = None;
    let mut at = 8;
    while at + 8 <= png.len() {
        let length = u32_at(png, at)? as usize;
        let kind = &png[at + 4..at + 8];
        let body = &png[(at + 8).min(png.len())..(at + 8).saturating_add(length).min(png.len())];
        match kind {
            b"IDAT" => data.extend_from_slice(body),
            b"PLTE" => palette = length as f64 / 3.,
            b"tRNS" => alphas = Some(body),
            b"IEND" => break,
            _ => (),
        }
        at = at.saturating_add(12).saturating_add(length);
    }
    // A palette is invisible when every one of its colours is.
    if color == 3 {
        return Some(alphas.is_some_and(|a| {
            palette > 0. && a.len() as f64 >= palette && a.iter().all(|&x| x == 0)
        }));
    }
    // Only grey with alpha (4) and colour with alpha (6) carry alpha in each pixel.
    if (color != 4 && color != 6) || (depth != 8 && depth != 16) {
        return Some(false);
    }
    let Ok(mut pixels) = miniz_oxide::inflate::decompress_to_vec_zlib(&data) else {
        return Some(false);
    };
    let bpp = (if color == 6 { 4 } else { 2 }) * usize::from(depth) / 8;
    let stride = width * bpp;
    if pixels.len() < height * (stride + 1) {
        return Some(false);
    }
    let mut previous = vec![0u8; stride];
    for y in 0..height {
        let filter = pixels[y * (stride + 1)];
        let row = &mut pixels[y * (stride + 1) + 1..(y + 1) * (stride + 1)];
        for i in 0..stride {
            let left = if i >= bpp { row[i - bpp] } else { 0 };
            let up = previous[i];
            let corner = if i >= bpp { previous[i - bpp] } else { 0 };
            row[i] = row[i].wrapping_add(predict(filter, left, up, corner));
        }
        // The alpha is each pixel's last sample: its last byte, or last two at 16 bits.
        let mut i = bpp - 1;
        while i < stride {
            if row[i] != 0 || (depth == 16 && row[i - 1] != 0) {
                return Some(false);
            }
            i += bpp;
        }
        previous.copy_from_slice(row);
    }
    Some(true)
}

fn predict(filter: u8, left: u8, up: u8, corner: u8) -> u8 {
    let (a, b, c) = (i32::from(left), i32::from(up), i32::from(corner));
    match filter {
        1 => left,
        2 => up,
        3 => ((a + b) >> 1) as u8,
        4 => {
            let p = a + b - c;
            let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
            if pa <= pb && pa <= pc {
                left
            } else if pb <= pc {
                up
            } else {
                corner
            }
        }
        _ => 0,
    }
}
