//! Convert a picked macOS icon to a browser-compatible PNG. The caller bounds
//! the input and runs this on the blocking pool.

use objc2::rc::autoreleasepool;
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep};
use objc2_foundation::{NSData, NSDictionary};

const MAX_ICNS_SIDE: isize = 1024;

pub(super) fn to_png(bytes: &[u8], max_bytes: usize) -> Result<Vec<u8>, String> {
    // The ICNS header includes the length of the entire container.
    let length = bytes.get(4..8).and_then(|length| length.try_into().ok());
    if length.map(u32::from_be_bytes).map(|size| size as usize) != Some(bytes.len()) {
        return Err("invalid ICNS project icon".into());
    }

    autoreleasepool(|_| {
        let data = NSData::with_bytes(bytes);
        let reps = NSBitmapImageRep::imageRepsWithData(&data);
        let best = reps
            .iter()
            .filter_map(|rep| {
                let rep = rep.downcast::<NSBitmapImageRep>().ok()?;
                let (width, height) = (rep.pixelsWide(), rep.pixelsHigh());
                ((1..=MAX_ICNS_SIDE).contains(&width) && (1..=MAX_ICNS_SIDE).contains(&height))
                    .then_some((width * height, rep))
            })
            .max_by_key(|(area, _)| *area)
            .map(|(_, rep)| rep)
            .ok_or_else(|| "ICNS project icon contains no supported bitmap".to_owned())?;
        // SAFETY: An empty dictionary supplies no values requiring type validation.
        let png = unsafe {
            best.representationUsingType_properties(
                NSBitmapImageFileType::PNG,
                &NSDictionary::new(),
            )
        }
        .ok_or_else(|| "could not convert ICNS project icon to PNG".to_owned())?;
        if png.len() > max_bytes {
            return Err("converted project icon is too large (maximum 4 MB)".into());
        }
        Ok(png.to_vec())
    })
}
