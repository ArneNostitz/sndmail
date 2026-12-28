//! IMAP IDLE — the mail server telling us when something changed.
//!
//! Polling asks "anything new?" on a schedule and is mostly told "no". IDLE
//! inverts it: the client opens the connection outbound, says IDLE, and the
//! server holds it and speaks when there is something to say. It works from a
//! laptop behind NAT precisely because the connection was dialled out —
//! nothing needs a public address.
//!
//! What arrives is only a doorbell: the payload is ignored and the answer is
//! the normal sync, so Gmail accounts keep the Gmail API as their source of
//! truth. There is no timer behind it, so `hold` must never sit on a dead
//! socket: it proves the line every few minutes, gives up when the computer
//! has slept, and reports `Live` on every connection so the caller can catch
//! up on whatever arrived while nobody was listening.

use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use async_imap::extensions::idle::IdleResponse;
use async_imap::types::NameAttribute;
use futures::StreamExt;
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use super::client::connect;
use super::types::ImapConfig;

/// How often IDLE is re-issued. RFC 2177 only asks for 29 minutes, but this is
/// also what notices a socket that died without a word (a network change, a
/// router reboot), and nothing else would.
const IDLE_RENEW: Duration = Duration::from_secs(4 * 60);

/// How long the server may take to answer a command on the push connection.
const REPLY_TIMEOUT: Duration = Duration::from_secs(20);

const SLEEP_TICK: Duration = Duration::from_secs(5);

/// A connection that lasted this long was a working one: its end is an
/// ordinary drop, not another failure in a row.
const STABLE_AFTER: Duration = Duration::from_secs(60);

pub(crate) const NO_IDLE: &str = "server does not support IMAP IDLE";
pub(crate) const NO_FOLDER: &str = "IMAP IDLE: folder not available";

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum IdleEvent {
    /// IDLE is open. Anything that arrived before this moment went unannounced.
    Live,
    /// The server says the mailbox changed.
    Changed,
}

/// Which mailbox a connection listens to; IDLE only speaks about one.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) enum Folder {
    Inbox,
    /// Gmail's All Mail, whose name is translated and so has to be looked up.
    AllMail,
    /// By its readable name.
    Named(String),
}

impl Folder {
    async fn path(&self, session: &mut super::client::ImapSession) -> Result<String, String> {
        match self {
            Folder::Inbox => Ok("INBOX".into()),
            Folder::Named(name) => Ok(utf7_imap::encode_utf7_imap(name.clone())),
            Folder::AllMail => {
                let names = reply("list", session.list(Some(""), Some("*"))).await?;
                let names: Vec<_> = tokio::time::timeout(REPLY_TIMEOUT, names.collect())
                    .await
                    .map_err(|_| "IMAP IDLE list timed out".to_string())?;
                names
                    .iter()
                    .flatten()
                    .find(|name| name.attributes().contains(&NameAttribute::All))
                    .map(|name| name.name().to_owned())
                    .ok_or_else(|| NO_FOLDER.to_owned())
            }
        }
    }
}

/// Resolves shortly after the computer wakes from sleep. The monotonic clock
/// behind `sleep` stops while it is asleep and the wall clock does not.
async fn woke_from_sleep() {
    loop {
        let before = SystemTime::now();
        tokio::time::sleep(SLEEP_TICK).await;
        if before.elapsed().is_ok_and(|elapsed| elapsed > SLEEP_TICK * 6) {
            return;
        }
    }
}

async fn reply<T, E: std::fmt::Display>(
    what: &str,
    answer: impl Future<Output = Result<T, E>>,
) -> Result<T, String> {
    tokio::time::timeout(REPLY_TIMEOUT, answer)
        .await
        .map_err(|_| format!("IMAP IDLE {what} timed out"))?
        .map_err(|error| format!("IMAP IDLE {what}: {error}"))
}

/// Hold one IDLE connection on `folder` until it ends. Returns `Ok` only when
/// cancelled; every other ending is an error and the caller reconnects.
pub(crate) async fn hold(
    config: &ImapConfig,
    folder: &Folder,
    token: &CancellationToken,
    mut on_event: impl FnMut(IdleEvent),
) -> Result<(), String> {
    let mut session = connect(config).await?;
    if !reply("capability", session.capabilities()).await?.has_str("IDLE") {
        return Err(NO_IDLE.into());
    }
    let path = folder.path(&mut session).await?;
    reply("select", session.select(&path)).await?;
    // Mail can also be announced between two IDLE commands. The library files
    // those lines here instead of returning them.
    let between = session.unsolicited_responses.clone();
    let mut live = false;

    loop {
        let mut handle = session.idle();
        reply("start", handle.init()).await?;
        let mut missed = false;
        while between.try_recv().is_ok() {
            missed = true;
        }
        if !live {
            live = true;
            on_event(IdleEvent::Live);
        } else if missed {
            on_event(IdleEvent::Changed);
        }

        {
            // The library's own timeout restarts on every keep-alive line, so
            // the renewal is timed here.
            let (wait, _interrupt) = handle.wait_with_timeout(IDLE_RENEW * 2);
            tokio::select! {
                answer = wait => match answer {
                    Ok(IdleResponse::NewData(_)) => on_event(IdleEvent::Changed),
                    Ok(IdleResponse::Timeout) => {}
                    // Nobody interrupts it: this is how the end of the stream reads.
                    Ok(IdleResponse::ManualInterrupt) => {
                        return Err("IMAP IDLE: the server closed the connection".into())
                    }
                    Err(error) => return Err(format!("IMAP IDLE ended: {error}")),
                },
                _ = tokio::time::sleep(IDLE_RENEW) => {}
                _ = woke_from_sleep() => {
                    return Err("IMAP IDLE: the computer was asleep".into())
                }
                _ = token.cancelled() => return Ok(()),
            }
        }

        session = reply("renew", handle.done()).await?;
    }
}

/// Counts failures in a row and says how long to wait before dialling again.
#[derive(Default)]
pub(crate) struct Redial {
    failures: u32,
}

impl Redial {
    /// `held` is how long the connection was live, if it ever was.
    pub(crate) fn after(&mut self, held: Option<Duration>, refused: bool) -> Duration {
        if held.is_some_and(|held| held >= STABLE_AFTER) {
            self.failures = 0;
        }
        let (first, cap) = if refused { (30, 600) } else { (1, 60) };
        let delay = (first << self.failures.min(6)).min(cap);
        self.failures = self.failures.saturating_add(1);
        Duration::from_secs(delay)
    }

    pub(crate) fn failures(&self) -> u32 {
        self.failures
    }
}

/// Errors that dialling again soon will not fix: a refused login, a wrong
/// security mode, a server without IDLE.
///
/// A DNS lookup failing is a Wi-Fi flap, not a misconfiguration — it stopped a
/// watcher for good on one blip, so it is not in this list.
pub(crate) fn is_refusal(error: &str) -> bool {
    let error = error.to_ascii_lowercase();
    error.contains("unknown security mode")
        || error.contains("authenticationfailed")
        || error.contains("invalid credentials")
        || error.contains("[auth]")
        || error.contains(&NO_IDLE.to_ascii_lowercase())
}

/// A watcher per account, so starting twice is a no-op and stopping is exact.
#[derive(Default)]
pub struct IdleRegistry {
    watchers: Mutex<HashMap<String, CancellationToken>>,
}

impl IdleRegistry {
    pub fn new() -> Self {
        Self::default()
    }
}

/// What the frontend is told when the server speaks.
#[derive(Clone, serde::Serialize)]
struct IdleActivity {
    account_id: String,
}

/// What the frontend is told when a watcher stopped for good.
#[derive(Clone, serde::Serialize)]
struct IdleFailure {
    account_id: String,
    error: String,
}

/// The watcher's connection state, so the app can say whether instant
/// delivery is actually live for an account rather than merely switched on.
#[derive(Clone, serde::Serialize)]
struct IdleStatus {
    account_id: String,
    /// "connected" while IDLE is held open, "disconnected" the moment it is not.
    state: &'static str,
}

fn emit_status(app: &AppHandle, account_id: &str, state: &'static str) {
    let _ = app.emit(
        "sndmail-idle-status",
        IdleStatus {
            account_id: account_id.to_string(),
            state,
        },
    );
}

/// Begin watching an account's INBOX. Starting an account that is already
/// watched replaces the old watcher, so a settings change cannot leave two.
pub async fn start(
    app: AppHandle,
    registry: Arc<IdleRegistry>,
    account_id: String,
    config: ImapConfig,
) -> Result<(), String> {
    stop(registry.clone(), &account_id).await;

    let token = CancellationToken::new();
    registry
        .watchers
        .lock()
        .await
        .insert(account_id.clone(), token.clone());

    tokio::spawn(async move {
        watch_loop(app, account_id, config, token).await;
    });
    Ok(())
}

/// Stop watching an account. Safe to call for an account that is not watched.
pub async fn stop(registry: Arc<IdleRegistry>, account_id: &str) {
    if let Some(token) = registry.watchers.lock().await.remove(account_id) {
        token.cancel();
    }
}

/// Stop every watcher — used when the setting is switched off or on shutdown.
pub async fn stop_all(registry: Arc<IdleRegistry>) {
    let mut watchers = registry.watchers.lock().await;
    for (_, token) in watchers.drain() {
        token.cancel();
    }
}

/// Reconnect until cancelled. A dropped connection is normal — servers close
/// idle sockets, laptops sleep, networks change. A refusal ends the loop: the
/// frontend owns the credentials and starts a new watcher with a fresh token.
async fn watch_loop(
    app: AppHandle,
    account_id: String,
    config: ImapConfig,
    token: CancellationToken,
) {
    let mut redial = Redial::default();
    loop {
        let mut live_since = None;
        let outcome = hold(&config, &Folder::Inbox, &token, |event| match event {
            IdleEvent::Live => {
                live_since = Some(tokio::time::Instant::now());
                emit_status(&app, &account_id, "connected");
            }
            IdleEvent::Changed => {
                let _ = app.emit(
                    "sndmail-idle-activity",
                    IdleActivity { account_id: account_id.clone() },
                );
            }
        })
        .await;
        let Err(error) = outcome else { return };
        if token.is_cancelled() {
            return;
        }
        emit_status(&app, &account_id, "disconnected");
        log::warn!("IDLE for {account_id} ended: {error}");
        if is_refusal(&error) {
            let _ = app.emit("sndmail-idle-failed", IdleFailure { account_id, error });
            return;
        }
        let delay = redial.after(live_since.map(|since| since.elapsed()), false);
        tokio::select! {
            _ = token.cancelled() => return,
            _ = tokio::time::sleep(delay) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redial_is_quick_for_a_drop_and_patient_with_a_refusal() {
        let mut redial = Redial::default();
        assert_eq!(redial.after(None, false), Duration::from_secs(1));
        assert_eq!(redial.after(None, false), Duration::from_secs(2));
        for _ in 0..20 { redial.after(None, false); }
        assert_eq!(redial.after(None, false), Duration::from_secs(60));
        assert_eq!(redial.after(None, true), Duration::from_secs(600));
        // A connection that held resets the count
        assert_eq!(redial.after(Some(STABLE_AFTER), false), Duration::from_secs(1));
        // One that is accepted and dropped at once does not
        assert_eq!(redial.after(Some(Duration::from_secs(1)), false), Duration::from_secs(2));
    }

    #[test]
    fn only_lasting_problems_count_as_a_refusal() {
        assert!(is_refusal("[AUTHENTICATIONFAILED] Invalid credentials (Failure)"));
        assert!(is_refusal(NO_IDLE));
        assert!(!is_refusal("failed to lookup address information"));
        assert!(!is_refusal("IMAP IDLE renew timed out"));
    }
}
