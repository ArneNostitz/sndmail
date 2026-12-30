//! The splash screen is nothing but the logo: the window is cut to its shape.
//!
//! A see-through web view needs a private macOS API, which the App Store
//! refuses. Rounding the window's own layer does not.

/// Corner radius of the logo as a share of its width (122.71 of 491).
const CORNER: f64 = 0.25;

/// Must run on the main thread, before the window is shown.
pub fn cut_to_logo(window: &tauri::WebviewWindow) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSColor, NSWindow};

    if MainThreadMarker::new().is_none() {
        return;
    }
    let Ok(pointer) = window.ns_window() else { return };
    // SAFETY: Tauri hands out its live NSWindow, and we are on the main thread
    let Some(ns_window) = (unsafe { pointer.cast::<NSWindow>().as_ref() }) else { return };

    ns_window.setOpaque(false);
    ns_window.setBackgroundColor(Some(&NSColor::clearColor()));
    ns_window.setHasShadow(false);

    let Some(view) = ns_window.contentView() else { return };
    view.setWantsLayer(true);
    if let Some(layer) = view.layer() {
        layer.setCornerRadius(view.frame().size.width * CORNER);
        layer.setMasksToBounds(true);
    }
}
