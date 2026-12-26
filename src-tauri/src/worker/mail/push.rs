//! The push connection of one mailbox: an IMAP IDLE socket that rings the
//! mailbox's bell. Gmail API accounts use Gmail's own IMAP server for it; the
//! History API sync that answers the bell decides what actually changed.

use std::sync::Arc;

use tokio::sync::Notify;
use tokio::time::Instant;

use super::*;
use crate::imap::idle::{hold, is_refusal, IdleEvent, Redial, NO_IDLE};

const GMAIL_IMAP_HOST: &str = "imap.gmail.com";

/// Network trouble this many times in a row is worth showing as a failure.
const FAILURES_WORTH_SHOWING: u32 = 5;

/// Gmail's IMAP endpoint (host, port, security). Fixture runs point it at a
/// local emulator or leave it unset, which turns the Gmail doorbell off so a
/// test never dials Google.
fn gmail_endpoint() -> Option<(String, u16, String)> {
    if std::env::var("SNDMAIL_WORKER_FIXTURE").as_deref() == Ok("1") {
        let value = std::env::var("SNDMAIL_WORKER_GMAIL_IMAP").ok()?;
        let (host, port) = value.rsplit_once(':')?;
        if !matches!(host, "127.0.0.1" | "localhost") { return None; }
        return Some((host.to_owned(), port.parse().ok()?, "none".to_owned()));
    }
    Some((GMAIL_IMAP_HOST.to_owned(), 993, "tls".to_owned()))
}

fn gmail_imap_config(endpoint: (String, u16, String), email: &str, access_token: String) -> ImapConfig {
    ImapConfig {
        host: endpoint.0,
        port: endpoint.1,
        // The value `imap::connect` matches on — "tls", never the "ssl" the
        // account form stores.
        security: endpoint.2,
        username: email.to_owned(),
        password: access_token,
        auth_method: "oauth2".into(),
        accept_invalid_certs: false,
    }
}

/// Read the account again for every connect, so a reconnect hours after launch
/// never offers an expired token or an old password. `None`: nothing to watch.
async fn config(context: &WorkerContext, http: &reqwest::Client, id: &str) -> Result<Option<ImapConfig>, String> {
    let mut db = open_db(context).await?;
    let Some(mut account) = load_account(&mut db, id).await? else { return Ok(None) };
    if account.provider == "imap" {
        fresh_imap_token(&mut db, http, &mut account).await?;
        return imap_config(&account).map(Some);
    }
    let Some(endpoint) = gmail_endpoint() else { return Ok(None) };
    let token = gmail_token(&mut db, http, &mut account).await?;
    Ok(Some(gmail_imap_config(endpoint, &account.email, token)))
}

/// Whether trying again soon is pointless until the person does something.
fn refused(error: &str) -> bool {
    is_refusal(error) || error.contains(" OAuth ") || error.ends_with(" missing")
}

async fn set_state(context: &WorkerContext, account: &str, state: &str, error: Option<&str>) {
    let saved = async {
        let mut db = open_db(context).await?;
        sqlx::query("INSERT INTO worker_push_status (account_id, state, error) VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET state = excluded.state, error = excluded.error, updated_at = unixepoch()")
            .bind(account).bind(state).bind(error).execute(&mut db).await.map_err(db_error)
    }.await;
    if let Err(error) = saved {
        log::warn!("push status not saved: {}", error_category(&error));
    }
}

/// Keep the connection open for as long as the account exists. `bell` asks for
/// a sync; `redial` cuts a wait between attempts short.
pub(super) async fn watch(
    context: WorkerContext,
    http: reqwest::Client,
    id: String,
    bell: Arc<Notify>,
    redial: Arc<Notify>,
) {
    let shutdown = context.shutdown();
    let mut attempts = Redial::default();
    set_state(&context, &id, "connecting", None).await;
    loop {
        // `hold` reports from inside the connection; the state is written here.
        let (live, mut went_live) = tokio::sync::mpsc::unbounded_channel();
        let mut live_since = None;
        let error = {
            let connection = async {
                let Some(config) = config(&context, &http, &id).await? else { return Ok(()) };
                hold(&config, &shutdown, |event| {
                    if event == IdleEvent::Live { let _ = live.send(()); }
                    // `Live` rings too: mail that came in while nobody was
                    // connected is not announced.
                    bell.notify_one();
                }).await
            };
            tokio::pin!(connection);
            loop {
                tokio::select! {
                    result = &mut connection => break result.err(),
                    Some(()) = went_live.recv() => {
                        live_since = Some(Instant::now());
                        set_state(&context, &id, "connected", None).await;
                    }
                }
            }
        };
        // Shutting down, or an account with nothing to watch.
        let Some(error) = error else { return };
        let refused = refused(&error);
        let delay = attempts.after(live_since.map(|since| since.elapsed()), refused);
        let category = if error == NO_IDLE { NO_IDLE } else { error_category(&error) };
        log::warn!("push connection ended, next attempt in {}s: {category}", delay.as_secs());
        let state = if refused || attempts.failures() >= FAILURES_WORTH_SHOWING { "failed" } else { "connecting" };
        set_state(&context, &id, state, Some(category)).await;
        tokio::select! {
            _ = shutdown.cancelled() => return,
            _ = redial.notified() => {},
            _ = tokio::time::sleep(delay) => {},
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gmail_uses_xoauth2_over_tls() {
        let endpoint = ("imap.gmail.com".to_owned(), 993, "tls".to_owned());
        let config = gmail_imap_config(endpoint, "me@example.com", "token".into());
        assert_eq!(config.security, "tls");
        assert_eq!(config.auth_method, "oauth2");
        assert_eq!(config.username, "me@example.com");
        assert_eq!(config.password, "token");
    }

    #[test]
    fn a_revoked_login_is_a_refusal_and_an_outage_is_not() {
        assert!(refused("Gmail OAuth invalid_grant"));
        assert!(refused("Gmail refresh token missing"));
        assert!(!refused("refresh Gmail token: connection refused"));
        assert!(!refused("Gmail token refresh returned HTTP 503"));
    }
}
