//! "Launch at login" for the App Store build.
//!
//! The autostart plugin writes a LaunchAgent into the home folder, which the
//! sandbox redirects into the app's own container where launchd never looks.
//! `SMAppService` is Apple's way to do it from there (macOS 13 and later).

#[cfg(all(target_os = "macos", feature = "app-store"))]
mod imp {
    use objc2_service_management::{SMAppService, SMAppServiceStatus};

    pub fn enabled() -> Result<bool, String> {
        // SAFETY: plain property reads on the app's own service object
        Ok(unsafe { SMAppService::mainAppService().status() } == SMAppServiceStatus::Enabled)
    }

    pub fn set(enabled: bool) -> Result<(), String> {
        // SAFETY: both calls are synchronous and report failure as an NSError
        let service = unsafe { SMAppService::mainAppService() };
        let result = if enabled {
            unsafe { service.registerAndReturnError() }
        } else {
            unsafe { service.unregisterAndReturnError() }
        };
        result.map_err(|error| error.localizedDescription().to_string())?;
        if enabled && unsafe { service.status() } == SMAppServiceStatus::RequiresApproval {
            return Err("Allow sndmail in System Settings, General, Login Items.".into());
        }
        Ok(())
    }
}

#[cfg(not(all(target_os = "macos", feature = "app-store")))]
mod imp {
    const ELSEWHERE: &str = "This build uses the autostart plugin.";

    pub fn enabled() -> Result<bool, String> {
        Err(ELSEWHERE.into())
    }

    pub fn set(_enabled: bool) -> Result<(), String> {
        Err(ELSEWHERE.into())
    }
}

#[tauri::command(async)]
pub fn login_item_enabled() -> Result<bool, String> {
    imp::enabled()
}

#[tauri::command(async)]
pub fn login_item_set(enabled: bool) -> Result<(), String> {
    imp::set(enabled)
}
