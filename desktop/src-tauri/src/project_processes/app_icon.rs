//! Finds the application a process belongs to and renders its Finder icon.

use std::path::{Path, PathBuf};

/// Twice the size the panel shows, for Retina displays.
#[cfg(target_os = "macos")]
const ICON_PIXELS: isize = 32;

/// The outermost bundle, so helpers nested inside an app show that app's icon.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn app_bundle(executable: &Path) -> Option<PathBuf> {
    executable
        .ancestors()
        .skip(1)
        .filter(|path| is_bundle_name(path))
        .last()
        .map(Path::to_path_buf)
}

fn is_bundle_name(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("app"))
}

/// The icon of an application bundle as a base64 PNG.
#[tauri::command]
pub(crate) async fn project_process_app_icon(app_path: String) -> Result<String, String> {
    crate::run_blocking(move || {
        let path = Path::new(&app_path);
        if !path.is_absolute() || !is_bundle_name(path) || !path.is_dir() {
            return Err(format!("not an application bundle: {app_path}"));
        }
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        render_png(&app_path).map(|png| STANDARD.encode(png))
    })
    .await
}

#[cfg(target_os = "macos")]
fn render_png(app_path: &str) -> Result<Vec<u8>, String> {
    use objc2::{rc::autoreleasepool, AnyThread};
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSDeviceRGBColorSpace, NSGraphicsContext,
        NSWorkspace,
    };
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};

    autoreleasepool(|_| {
        let icon = NSWorkspace::sharedWorkspace().iconForFile(&NSString::from_str(app_path));
        // SAFETY: Null planes make AppKit allocate the bitmap storage itself.
        let bitmap = unsafe {
            NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
                NSBitmapImageRep::alloc(),
                std::ptr::null_mut(),
                ICON_PIXELS,
                ICON_PIXELS,
                8,
                4,
                true,
                false,
                NSDeviceRGBColorSpace,
                0,
                0,
            )
        }
        .ok_or_else(|| "could not allocate an application icon".to_owned())?;
        let context = NSGraphicsContext::graphicsContextWithBitmapImageRep(&bitmap)
            .ok_or_else(|| "could not draw an application icon".to_owned())?;
        let side = ICON_PIXELS as f64;
        // The current context is per thread, so this never affects the UI.
        NSGraphicsContext::saveGraphicsState_class();
        NSGraphicsContext::setCurrentContext(Some(&context));
        icon.drawInRect(NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(side, side)));
        context.flushGraphics();
        NSGraphicsContext::restoreGraphicsState_class();
        // SAFETY: An empty dictionary supplies no values requiring type validation.
        unsafe {
            bitmap.representationUsingType_properties(
                NSBitmapImageFileType::PNG,
                &NSDictionary::new(),
            )
        }
        .map(|png| png.to_vec())
        .ok_or_else(|| "could not encode an application icon".to_owned())
    })
}

#[cfg(not(target_os = "macos"))]
fn render_png(_app_path: &str) -> Result<Vec<u8>, String> {
    Err("application icons are available on macOS only".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helpers_belong_to_the_outermost_application() {
        let bundle = |path: &str| app_bundle(Path::new(path));
        assert_eq!(
            bundle("/Applications/Editor.app/Contents/Frameworks/Helper.app/Contents/MacOS/Helper"),
            Some("/Applications/Editor.app".into())
        );
        assert_eq!(bundle("/usr/local/bin/node"), None);
        assert_eq!(bundle("/work/tool.app"), None, "a plain file named .app");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn renders_a_visible_icon_of_the_requested_size() {
        let png = render_png("/System/Applications/Utilities/Terminal.app").unwrap();
        let image = tauri::image::Image::from_bytes(&png).unwrap();
        assert_eq!((image.width(), image.height()), (32, 32));
        assert!(image.rgba().chunks(4).any(|pixel| pixel[3] == 255));
    }
}
