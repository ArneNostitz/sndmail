//! Where the main window opens, and how big.
//!
//! On a Mac, AppKit remembers this itself: a window with a frame autosave name
//! writes its size and place to the user defaults on every move or resize, and
//! brings a saved frame back onto a screen that is still connected. It also
//! keeps screens of different pixel density apart, which saving physical
//! pixels through Tauri would not.
//!
//! Other platforms keep the size in `tauri.conf.json`.

/// Sidebar (240), message list (420), details pane (240) and room for a
/// newsletter, which is usually 600 to 700 wide.
#[cfg(any(target_os = "macos", test))]
const PREFERRED_WIDTH: f64 = 1700.0;
#[cfg(any(target_os = "macos", test))]
const PREFERRED_HEIGHT: f64 = 1100.0;

/// The first frame as `(x, y, width, height)`: the preferred size, cut down to
/// the free area of the screen (without menu bar and Dock) and centred in it.
#[cfg(any(target_os = "macos", test))]
fn first_frame((x, y, width, height): (f64, f64, f64, f64)) -> (f64, f64, f64, f64) {
    let w = PREFERRED_WIDTH.min(width);
    let h = PREFERRED_HEIGHT.min(height);
    (x + ((width - w) / 2.0).floor(), y + ((height - h) / 2.0).floor(), w, h)
}

/// Put the window back where it was last left, or give it its first size.
/// Must run on the main thread, before the window is shown.
#[cfg(target_os = "macos")]
pub fn restore(window: &tauri::WebviewWindow) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSScreen, NSWindow};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};

    let Some(main_thread) = MainThreadMarker::new() else { return };
    let Ok(pointer) = window.ns_window() else { return };
    // SAFETY: Tauri hands out its live NSWindow, and we are on the main thread
    let Some(ns_window) = (unsafe { pointer.cast::<NSWindow>().as_ref() }) else { return };

    let name = NSString::from_str("sndmail-main");
    if !ns_window.setFrameUsingName(&name) {
        if let Some(screen) = ns_window.screen().or_else(|| NSScreen::mainScreen(main_thread)) {
            let free = screen.visibleFrame();
            let (x, y, w, h) =
                first_frame((free.origin.x, free.origin.y, free.size.width, free.size.height));
            ns_window.setFrame_display(NSRect::new(NSPoint::new(x, y), NSSize::new(w, h)), false);
        }
    }
    ns_window.setFrameAutosaveName(&name);
}

#[cfg(test)]
mod tests {
    use super::first_frame;

    #[test]
    fn fills_a_laptop_screen_without_leaving_it() {
        assert_eq!(first_frame((0.0, 70.0, 1512.0, 874.0)), (0.0, 70.0, 1512.0, 874.0));
    }

    #[test]
    fn stays_at_the_preferred_size_in_the_middle_of_a_large_screen() {
        assert_eq!(first_frame((-2560.0, 0.0, 2560.0, 1400.0)), (-2130.0, 150.0, 1700.0, 1100.0));
    }
}
