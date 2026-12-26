use std::path::{Path, PathBuf};

const LABEL: &str = "com.anydaysomething.sndmail.worker";

/// Install the helper as a per-user macOS LaunchAgent and start it now.
/// `executable` must be the signed helper bundled with the installed app.
#[cfg(target_os = "macos")]
pub fn install(executable: &Path) -> Result<PathBuf, String> {
    use std::fs;

    if !executable.is_file() {
        return Err(format!(
            "background worker executable is missing: {}",
            executable.display()
        ));
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "HOME is not set; cannot install the login item".to_string())?;
    let directory = home.join("Library/LaunchAgents");
    fs::create_dir_all(&directory)
        .map_err(|error| format!("create LaunchAgents directory: {error}"))?;
    let plist = directory.join(format!("{LABEL}.plist"));
    let plist_path = plist.to_str().ok_or("invalid plist path")?;
    let xml = launch_agent_plist(executable, &fingerprint(executable)?);
    let domain = launchctl_domain()?;
    let service = format!("{domain}/{LABEL}");
    if fs::read_to_string(&plist).ok().as_deref() == Some(xml.as_str()) {
        // A matching file does not prove launchd loaded it: the service may
        // have been manually booted out or an earlier bootstrap may have
        // failed. Preserve a running process, but repair the unloaded case.
        if !service_is_loaded(&service) {
            load(&domain, &service, plist_path)?;
        }
        return Ok(plist);
    }

    // The file is written only once the old helper is gone. Written first, a
    // helper that refused to stop would look current on the next launch.
    unload(&service)?;
    let temp = directory.join(format!(".{LABEL}.{}.tmp", std::process::id()));
    fs::write(&temp, xml).map_err(|error| format!("write LaunchAgent plist: {error}"))?;
    fs::rename(&temp, &plist).map_err(|error| format!("install LaunchAgent plist: {error}"))?;
    load(&domain, &service, plist_path)?;
    Ok(plist)
}

/// Identifies this build of the helper. An update replaces the file but not
/// the process launchd is running, and the path alone never changes.
#[cfg(any(target_os = "macos", test))]
fn fingerprint(executable: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(executable)
        .map_err(|error| format!("read background worker executable: {error}"))?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher)
        .map_err(|error| format!("read background worker executable: {error}"))?;
    Ok(hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Stop the running helper and wait until launchd has let go of it: `bootout`
/// can return first, and a bootstrap during that time is refused.
#[cfg(target_os = "macos")]
fn unload(service: &str) -> Result<(), String> {
    use std::time::{Duration, Instant};

    let _ = std::process::Command::new("launchctl")
        .args(["bootout", service])
        .output();
    // launchd itself kills a helper that ignores the request after 20 seconds
    let deadline = Instant::now() + Duration::from_secs(25);
    while service_is_loaded(service) {
        if Instant::now() > deadline {
            return Err("the previous background mail helper did not stop".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn load(domain: &str, service: &str, plist: &str) -> Result<(), String> {
    run_launchctl(&["enable", service])?;
    let mut attempt = 0;
    loop {
        match run_launchctl(&["bootstrap", domain, plist]) {
            Ok(()) => return Ok(()),
            // Loaded after all, by login or by another copy of the app
            Err(_) if service_is_loaded(service) => return Ok(()),
            Err(error) if attempt >= 5 => return Err(error),
            Err(_) => {
                attempt += 1;
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn service_is_loaded(service: &str) -> bool {
    std::process::Command::new("launchctl")
        .args(["print", service])
        .output()
        .is_ok_and(|output| output.status.success())
}

/// Remove the per-user login item and unload its current instance.
#[cfg(target_os = "macos")]
pub fn uninstall() -> Result<(), String> {
    use std::fs;
    use std::process::Command;

    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "HOME is not set; cannot remove the login item".to_string())?;
    let plist = home
        .join("Library/LaunchAgents")
        .join(format!("{LABEL}.plist"));
    let domain = launchctl_domain()?;
    // A not-loaded service is a normal state during removal.
    let _ = Command::new("launchctl")
        .args(["bootout", &format!("{domain}/{LABEL}")])
        .status();
    if plist.exists() {
        fs::remove_file(plist).map_err(|error| format!("remove LaunchAgent plist: {error}"))?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn launchctl_domain() -> Result<String, String> {
    let uid = unsafe { libc::geteuid() };
    Ok(format!("gui/{uid}"))
}

#[cfg(target_os = "macos")]
fn run_launchctl(args: &[&str]) -> Result<(), String> {
    let output = std::process::Command::new("launchctl")
        .args(args)
        .output()
        .map_err(|error| format!("run launchctl {}: {error}", args.join(" ")))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "launchctl {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

/// `Interactive`, not `Background`: macOS starves a background job of processor
/// and disk time whenever the Mac is busy. The helper then took seconds to
/// start, and a login code is only useful while the user is waiting for it.
#[cfg(any(target_os = "macos", test))]
fn launch_agent_plist(executable: &Path, build: &str) -> String {
    let executable = xml_escape(&executable.to_string_lossy());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>{executable}</string><string>--background-worker</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>SNDMAIL_WORKER_BUILD</key><string>{build}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>/dev/null</string>
</dict>
</plist>
"#
    )
}

#[cfg(any(target_os = "macos", test))]
fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// This launch item is a macOS feature. Other platforms report it clearly.
#[cfg(not(target_os = "macos"))]
pub fn install(_executable: &Path) -> Result<PathBuf, String> {
    Err(
        "automatic background worker login registration is currently supported on macOS only"
            .into(),
    )
}

#[cfg(not(target_os = "macos"))]
pub fn uninstall() -> Result<(), String> {
    Err(
        "automatic background worker login registration is currently supported on macOS only"
            .into(),
    )
}

#[cfg(test)]
mod tests {
    use super::{fingerprint, launch_agent_plist};

    #[test]
    fn an_updated_helper_at_the_same_path_changes_the_login_item() {
        let path = std::env::temp_dir().join(format!("sndmail & worker {}", std::process::id()));
        let plist = |contents: &str| {
            std::fs::write(&path, contents).unwrap();
            launch_agent_plist(&path, &fingerprint(&path).unwrap())
        };
        let first = plist("build one");
        assert_eq!(first, plist("build one"));
        assert_ne!(first, plist("build two"));
        assert!(first.contains("sndmail &amp; worker"));
        assert!(!first.contains("Background</string>") && !first.contains("LowPriorityIO"));
        std::fs::remove_file(&path).unwrap();
    }
}
