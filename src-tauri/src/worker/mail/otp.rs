//! One-time code detection and durable notification dedup for the headless
//! worker. Fresh codes are copied immediately and remain available in the OS banner.

use super::code::detect;
use regex::Regex;
use sqlx::{Connection, Row, SqliteConnection, sqlite::SqliteConnectOptions};
use std::borrow::Cow;
use std::collections::HashSet;
use std::sync::{mpsc, Arc, Mutex, OnceLock};

const MAX_AGE_MS: i64 = 10 * 60 * 1000;

/// Announces a fresh one-time code or sign-in link. Returns whether this mail is
/// one, in which case it is not also announced as ordinary new mail.
pub(super) async fn maybe_notify(
    db: &mut SqliteConnection,
    account: &str,
    thread: &str,
    message: &str,
    subject: Option<&str>,
    body_text: Option<&str>,
    body_html: Option<&str>,
    date_ms: i64,
    sender: Option<&str>,
) -> Result<bool, String> {
    let now = chrono::Utc::now().timestamp_millis();
    if date_ms <= 0 || date_ms > now + 60_000 || now - date_ms > MAX_AGE_MS {
        return Ok(false);
    }
    let enabled: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'otp_detection'")
        .fetch_optional(&mut *db).await.map_err(|e| format!("OTP setting: {e}"))?;
    if enabled.as_deref() == Some("false") { return Ok(false); }
    let notifications_enabled: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'notifications_enabled'")
        .fetch_optional(&mut *db).await.map_err(|e| format!("OTP setting: {e}"))?;
    let notifications_enabled = notifications_enabled.as_deref() != Some("false");
    let body = readable_body(body_text, body_html);
    let body = body.as_deref();
    let code = subject.and_then(detect).or_else(|| body.and_then(detect));
    let sign_in_link = body_html.and_then(|html| detect_sign_in_link(html, subject, body));
    if code.is_none() && sign_in_link.is_none() { return Ok(false); }
    sqlx::query("INSERT OR IGNORE INTO worker_otp_notifications (account_id, message_id) VALUES (?, ?)")
        .bind(account).bind(message).execute(&mut *db).await.map_err(|e| format!("OTP dedup: {e}"))?;
    let delivered: i64 = sqlx::query("SELECT delivered FROM worker_otp_notifications WHERE account_id = ? AND message_id = ?")
        .bind(account).bind(message).fetch_one(&mut *db).await.map_err(|e| format!("OTP dedup: {e}"))?
        .get("delivered");
    if delivered != 0 { return Ok(true); }
    let mut url = reqwest::Url::parse("sndmail://open").expect("fixed mail link base");
    url.query_pairs_mut().append_pair("account", account).append_pair("thread", thread).append_pair("message", message);
    dispatch(db, NotificationJob::Code {
        code, sign_in_link, notifications_enabled,
        sender: sender.unwrap_or("Your mail").to_owned(),
        account: account.to_owned(), message: message.to_owned(), link: url.to_string(),
    }).await?;
    Ok(true)
}

pub(super) async fn maybe_notify_mail(
    db: &mut SqliteConnection,
    account: &str,
    thread: &str,
    message: &str,
    subject: Option<&str>,
    date_ms: i64,
    from_address: Option<&str>,
) -> Result<(), String> {
    let now = chrono::Utc::now().timestamp_millis();
    if date_ms <= 0 || date_ms > now + 60_000 || now - date_ms > MAX_AGE_MS { return Ok(()); }
    let enabled: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'notifications_enabled'")
        .fetch_optional(&mut *db).await.map_err(|e| format!("mail notification setting: {e}"))?;
    if enabled.as_deref() == Some("false") { return Ok(()); }
    let accounts: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'notify_accounts'")
        .fetch_optional(&mut *db).await.map_err(|e| format!("mail notification setting: {e}"))?;
    if accounts.as_deref().is_some_and(|v| !v.split(',').any(|item| item.trim() == account)) { return Ok(()); }
    // Unreadable rules must not hold up the mail itself
    let asked = super::rules::ask_to_notify(db, account, message).await.unwrap_or_else(|error| {
        log::warn!("{error}");
        false
    });
    let smart: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'smart_notifications'")
        .fetch_optional(&mut *db).await.map_err(|e| format!("mail notification setting: {e}"))?;
    if smart.as_deref() != Some("false") && !asked {
        let vip: bool = if let Some(from) = from_address {
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM notification_vips WHERE account_id = ? AND lower(email_address) = lower(?)")
                .bind(account).bind(from).fetch_one(&mut *db).await.unwrap_or(0) > 0
        } else { false };
        if !vip {
            let category: Option<String> = sqlx::query_scalar("SELECT category FROM thread_categories WHERE account_id = ? AND thread_id = ?")
                .bind(account).bind(thread).fetch_optional(&mut *db).await.unwrap_or(None);
            let category = match category {
                Some(category) => category,
                None => category_by_rules(db, account, thread, message, from_address).await?.to_owned(),
            };
            let allowed: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'notify_categories'")
                .fetch_optional(&mut *db).await.map_err(|e| format!("mail notification setting: {e}"))?;
            let allowed = allowed.as_deref().unwrap_or("Primary");
            if !allowed.split(',').any(|item| item.trim() == category) { return Ok(()); }
        }
    }
    sqlx::query("INSERT OR IGNORE INTO worker_mail_notifications (account_id, message_id) VALUES (?, ?)")
        .bind(account).bind(message).execute(&mut *db).await.map_err(|e| format!("mail notification dedup: {e}"))?;
    let delivered: i64 = sqlx::query("SELECT delivered FROM worker_mail_notifications WHERE account_id = ? AND message_id = ?")
        .bind(account).bind(message).fetch_one(&mut *db).await.map_err(|e| format!("mail notification dedup: {e}"))?.get("delivered");
    if delivered != 0 { return Ok(()); }
    let mut url = reqwest::Url::parse("sndmail://open").expect("fixed mail link base");
    url.query_pairs_mut().append_pair("account", account).append_pair("thread", thread).append_pair("message", message);
    dispatch(db, NotificationJob::Mail {
        sender: from_address.unwrap_or("New mail").to_owned(),
        subject: subject.unwrap_or("(No subject)").to_owned(),
        account: account.to_owned(), message: message.to_owned(), link: url.to_string(),
    }).await?;
    Ok(())
}

async fn category_by_rules(
    db: &mut SqliteConnection,
    account: &str,
    thread: &str,
    message: &str,
    from_address: Option<&str>,
) -> Result<&'static str, String> {
    let labels: Vec<String> = sqlx::query_scalar("SELECT label_id FROM thread_labels WHERE account_id = ? AND thread_id = ?")
        .bind(account).bind(thread).fetch_all(&mut *db).await.map_err(|e| format!("mail category: {e}"))?;
    let unsubscribable: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE account_id = ? AND id = ? AND COALESCE(list_unsubscribe, '') <> ''")
        .bind(account).bind(message).fetch_one(&mut *db).await.map_err(|e| format!("mail category: {e}"))?;
    Ok(super::category::by_rules(&labels, from_address, unsubscribable > 0))
}

enum NotificationJob {
    Code { code: Option<String>, sign_in_link: Option<String>, notifications_enabled: bool, sender: String, account: String, message: String, link: String },
    Mail { sender: String, subject: String, account: String, message: String, link: String },
    /// Only look up whether macOS lets the helper show notifications.
    Permission,
}

impl NotificationJob {
    fn identity(&self) -> String {
        match self {
            Self::Code { account, message, .. } => format!("code:{account}:{message}"),
            Self::Mail { account, message, .. } => format!("mail:{account}:{message}"),
            Self::Permission => "permission".into(),
        }
    }
}

/// Record the current permission. It changes in System Settings, and the record
/// is otherwise as old as the last notification.
pub(super) async fn refresh_permission(db: &mut SqliteConnection) -> Result<(), String> {
    dispatch(db, NotificationJob::Permission).await
}

async fn record_permission(db: &mut SqliteConnection, permission: &str) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO worker_notification_status (id, phase, permission) VALUES (1, 'ready', ?) ON CONFLICT(id) DO UPDATE SET permission = excluded.permission, \
            phase = CASE WHEN excluded.permission = 'authorized' AND error = 'permission_denied' THEN 'ready' ELSE phase END, \
            error = CASE WHEN excluded.permission = 'authorized' AND error = 'permission_denied' THEN NULL ELSE error END, updated_at = unixepoch()")
        .bind(permission).execute(db).await.map(|_| ())
}

pub(super) async fn retry_pending(db: &mut SqliteConnection) -> Result<(), String> {
    let now = chrono::Utc::now().timestamp_millis();
    for table in ["worker_otp_notifications", "worker_mail_notifications"] {
        let query = format!("SELECT n.account_id, n.message_id, m.thread_id, m.subject, m.body_text, m.body_html, m.date, m.from_address FROM {table} n JOIN messages m ON m.account_id = n.account_id AND m.id = n.message_id JOIN threads t ON t.account_id = m.account_id AND t.id = m.thread_id WHERE n.delivered = 0 AND m.date BETWEEN ? AND ? AND m.is_read = 0 AND COALESCE(t.is_muted, 0) = 0 AND EXISTS (SELECT 1 FROM thread_labels l WHERE l.account_id = m.account_id AND l.thread_id = m.thread_id AND l.label_id = 'INBOX') AND NOT EXISTS (SELECT 1 FROM thread_labels l WHERE l.account_id = m.account_id AND l.thread_id = m.thread_id AND l.label_id IN ('SPAM','TRASH')) ORDER BY n.created_at DESC LIMIT 32");
        let rows = sqlx::query(&query).bind(now - MAX_AGE_MS).bind(now + 60_000)
            .fetch_all(&mut *db).await.map_err(|e| format!("notification retry: {e}"))?;
        for row in rows {
            let account: String = row.get("account_id");
            let message: String = row.get("message_id");
            let thread: String = row.get("thread_id");
            let subject: Option<String> = row.get("subject");
            let body_text: Option<String> = row.get("body_text");
            let body_html: Option<String> = row.get("body_html");
            let date: i64 = row.get("date");
            let from: Option<String> = row.get("from_address");
            if table == "worker_otp_notifications" {
                maybe_notify(db, &account, &thread, &message, subject.as_deref(), body_text.as_deref(), body_html.as_deref(), date, from.as_deref()).await?;
            } else {
                maybe_notify_mail(db, &account, &thread, &message, subject.as_deref(), date, from.as_deref()).await?;
            }
        }
    }
    Ok(())
}

async fn dispatch(db: &mut SqliteConnection, job: NotificationJob) -> Result<(), String> {
    let database: String = sqlx::query("PRAGMA database_list")
        .fetch_all(&mut *db).await.map_err(|e| format!("notification database: {e}"))?
        .into_iter().find(|row| row.get::<String, _>("name") == "main")
        .map(|row| row.get::<String, _>("file"))
        .ok_or("notification database unavailable")?;
    let queue = delivery_queue()?;
    let identity = job.identity();
    if !queue.in_flight.lock().map_err(|_| "notification state unavailable")?.insert(identity.clone()) {
        return Ok(());
    }
    if queue.sender.try_send((database, job)).is_err() {
        if let Ok(mut state) = queue.in_flight.lock() { state.remove(&identity); }
        // The durable intent row remains for the next bounded retry cycle.
        return Err("notification delivery queue is full".into());
    }
    Ok(())
}

struct DeliveryQueue {
    sender: mpsc::SyncSender<(String, NotificationJob)>,
    in_flight: Arc<Mutex<HashSet<String>>>,
}

fn delivery_queue() -> Result<&'static DeliveryQueue, String> {
    static QUEUE: OnceLock<DeliveryQueue> = OnceLock::new();
    if let Some(queue) = QUEUE.get() { return Ok(queue); }
    let (sender, receiver) = mpsc::sync_channel::<(String, NotificationJob)>(64);
    let in_flight = Arc::new(Mutex::new(HashSet::new()));
    let held = in_flight.clone();
    std::thread::Builder::new().name("sndmail-notifications".into()).spawn(move || {
        let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return; };
        // A banner that could not be shown is tried again after every sync. The
        // code is copied only once, or it would replace what the user copied since.
        let mut copied = HashSet::new();
        for (database, job) in receiver {
            let identity = job.identity();
            runtime.block_on(async {
                let shown = match &job {
                    NotificationJob::Code { code, sign_in_link, notifications_enabled, sender, account, message, link } => {
                        if let Some(code) = code {
                            if copied.insert(identity.clone()) { native::copy_code(code); }
                        }
                        if *notifications_enabled {
                            native::show(code.as_deref(), sign_in_link.as_deref(), sender, account, message, link).await
                        } else {
                            Ok(())
                        }
                    },
                    NotificationJob::Mail { sender, subject, account, message, link } =>
                        native::show_mail(sender, subject, account, message, link).await,
                    NotificationJob::Permission => Ok(()),
                };
                let permission = native::authorization_status().await;
                let options = SqliteConnectOptions::new().filename(database).create_if_missing(false)
                    .busy_timeout(std::time::Duration::from_secs(5));
                if let Ok(mut connection) = SqliteConnection::connect_with(&options).await {
                    if matches!(job, NotificationJob::Permission) {
                        if permission != "timeout" { let _ = record_permission(&mut connection, permission).await; }
                        return;
                    }
                    let phase = if shown.is_ok() { "ready" } else { "error" };
                    let error = shown.as_ref().err().map(|e| notification_error_category(e));
                    let _ = sqlx::query("INSERT INTO worker_notification_status (id, phase, permission, error) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET phase=excluded.phase, permission=excluded.permission, error=excluded.error, updated_at=unixepoch()")
                        .bind(phase).bind(permission).bind(error).execute(&mut connection).await;
                    if shown.is_ok() {
                        let (table, account, message) = match &job {
                            NotificationJob::Code { account, message, .. } => ("worker_otp_notifications", account, message),
                            NotificationJob::Mail { account, message, .. } => ("worker_mail_notifications", account, message),
                            NotificationJob::Permission => return,
                        };
                        let statement = format!("UPDATE {table} SET delivered = 1 WHERE account_id = ? AND message_id = ?");
                        let _ = sqlx::query(&statement).bind(account).bind(message).execute(&mut connection).await;
                    }
                }
                match shown {
                    Ok(()) => {},
                    Err(error) => eprintln!("sndmail worker notification: {}", notification_error_category(&error)),
                }
            });
            if let Ok(mut state) = held.lock() { state.remove(&identity); }
        }
    }).map_err(|_| "cannot start notification delivery")?;
    let _ = QUEUE.set(DeliveryQueue { sender, in_flight });
    QUEUE.get().ok_or("notification delivery unavailable".into())
}

fn notification_error_category(error: &str) -> &'static str {
    if error.contains("permission timed out") { "permission_timeout" }
    else if error.contains("permission denied") { "permission_denied" }
    else if error.contains("categories timed out") { "categories_timeout" }
    else if error.contains("rejected request") { "request_rejected" }
    else if error.contains("bundle identity") { "bundle_identity" }
    else { "delivery_unavailable" }
}

/// The words of a mail. Without a text part they come from the HTML with its
/// markup removed: a colour such as `#202124` next to "verification code" would
/// otherwise be taken for the code, and so would the number in an `&#8203;`.
fn readable_body<'a>(text: Option<&'a str>, html: Option<&str>) -> Option<Cow<'a, str>> {
    match text {
        Some(text) if !text.trim().is_empty() => Some(Cow::Borrowed(text)),
        _ => html.map(|html| Cow::Owned(visible_text(html))),
    }
}

/// Keeps the lines the reader sees: a code standing alone on its own line is
/// evidence that `detect` uses.
fn visible_text(html: &str) -> String {
    static HIDDEN: OnceLock<Regex> = OnceLock::new();
    static BREAK: OnceLock<Regex> = OnceLock::new();
    static TAG: OnceLock<Regex> = OnceLock::new();
    static SPACE: OnceLock<Regex> = OnceLock::new();
    let hidden = HIDDEN.get_or_init(|| Regex::new(r"(?is)<script\b.*?</script\s*>|<style\b.*?</style\s*>|<!--.*?-->").expect("fixed hidden html regex"));
    let line_break = BREAK.get_or_init(|| Regex::new(r"(?is)</?(?:address|article|blockquote|br|center|div|dd|dl|dt|footer|h[1-6]|header|hr|li|main|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)\b[^>]*>").expect("fixed html block regex"));
    let tag = TAG.get_or_init(|| Regex::new(r"(?s)<[^>]+>").expect("fixed html tag regex"));
    let space = SPACE.get_or_init(|| Regex::new(r"(?:\s|&#?\w{1,10};)+").expect("fixed space regex"));
    let without_hidden = hidden.replace_all(html, " ");
    line_break.split(&without_hidden)
        .map(|line| space.replace_all(&tag.replace_all(line, " "), " ").trim().to_owned())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn detect_sign_in_link(html: &str, subject: Option<&str>, body_text: Option<&str>) -> Option<String> {
    static ANCHOR: OnceLock<Regex> = OnceLock::new();
    static TAG: OnceLock<Regex> = OnceLock::new();
    static AUTH_CONTEXT: OnceLock<Regex> = OnceLock::new();
    static SIGN_IN_LABEL: OnceLock<Regex> = OnceLock::new();
    static NON_LOGIN_ACTION: OnceLock<Regex> = OnceLock::new();
    let anchor = ANCHOR.get_or_init(|| Regex::new(r#"(?is)<a\b[^>]*?href\s*=\s*[\"']([^\"']+)[\"'][^>]*>(.*?)</a\s*>"#).expect("fixed anchor regex"));
    let tags = TAG.get_or_init(|| Regex::new(r"(?is)<[^>]+>").expect("fixed html tag regex"));
    let auth_context = AUTH_CONTEXT.get_or_init(|| Regex::new(r"(?i)\b(?:magic\s+(?:(?:sign[ -]?in|log[ -]?in|login)\s+)?link|passwordless\s+(?:(?:sign[ -]?in|log[ -]?in|login)\s+)?link|(?:one[ -]?time|single[ -]?use)\s+(?:passwordless\s+)?(?:sign[ -]?in|log[ -]?in|login)\s+link|(?:sign[ -]?in|log[ -]?in|login)\s+(?:magic|passwordless)\s+link|einmalige[rnms]?\s+anmeldelink)\b").unwrap());
    let sign_in_label = SIGN_IN_LABEL.get_or_init(|| Regex::new(r"(?i)\b(?:sign\s+in|sign-in|signin|log\s+in|log-in|login|anmelden|einloggen)\b").unwrap());
    let non_login_action = NON_LOGIN_ACTION.get_or_init(|| Regex::new(r"(?i)\b(?:reset|activate|activation|confirm|confirmation|subscribe|subscription|purchase|register|registration|event|bestätig|bestaetig|aktivier|zurücksetzen|zuruecksetzen)\w*").unwrap());
    let context = format!("{} {} {}", subject.unwrap_or(""), visible_text(body_text.unwrap_or("")), visible_text(html));
    if !auth_context.is_match(&context) { return None; }
    for capture in anchor.captures_iter(html) {
        let raw_url = capture.get(1)?.as_str().trim();
        let decoded_url = raw_url.replace("&amp;", "&").replace("&#38;", "&").replace("&#x26;", "&").replace("&#X26;", "&");
        let url = decoded_url.as_str();
        let label_text = tags.replace_all(capture.get(2)?.as_str(), " ").replace("&nbsp;", " ");
        let Ok(parsed) = reqwest::Url::parse(url) else { continue; };
        if parsed.scheme() != "https" && parsed.scheme() != "http" { continue; }
        let path: Vec<String> = parsed.path_segments().map(|segments| segments.map(str::to_lowercase).collect()).unwrap_or_default();
        if ["unsubscribe", "preferences", "privacy", "terms", "imprint", "abmelden"].iter().any(|word| label_text.to_lowercase().contains(word) || path.iter().any(|part| part.contains(word))) { continue; }
        let provider_supabase = path.join("/") == "auth/v1/verify"
            && parsed.query_pairs().any(|(key, value)| key == "type" && value == "magiclink")
            && parsed.query_pairs().any(|(key, value)| key == "token_hash" && !value.trim().is_empty());
        let provider_appwrite = path.len() >= 3 && path[path.len() - 3..].join("/") == "account/sessions/magic-url"
            && parsed.query_pairs().any(|(key, value)| key == "userId" && !value.trim().is_empty())
            && parsed.query_pairs().any(|(key, value)| key == "secret" && !value.trim().is_empty());
        let provider_magic = provider_supabase || provider_appwrite;
        let magic_path = path.iter().any(|part| matches!(part.as_str(), "magic" | "magic-link" | "one-time" | "passwordless" | "sign-in-link"));
        let tracked_path = path.iter().any(|part| matches!(part.as_str(), "track" | "tracking" | "click" | "redirect" | "r" | "t"));
        let has_secret = parsed.query_pairs().any(|(key, value)|
            matches!(key.to_ascii_lowercase().as_str(), "token" | "code" | "key" | "state" | "ticket" | "auth" | "nonce" | "login_token" | "magic_token") && !value.trim().is_empty());
        let has_opaque_query = parsed.query_pairs().any(|(_, value)| !value.trim().is_empty());
        if non_login_action.is_match(&label_text) || path.iter().any(|part| non_login_action.is_match(part)) { continue; }
        if (sign_in_label.is_match(&label_text) || provider_magic) && (provider_magic || (has_secret && magic_path) || (tracked_path && has_opaque_query)) {
            return Some(parsed.to_string());
        }
    }
    None
}

#[cfg(target_os = "macos")]
mod native {
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, ProtocolObject};
    use objc2::{define_class, msg_send, AnyThread};
    use objc2_foundation::{NSArray, NSBundle, NSDictionary, NSError, NSObject, NSObjectProtocol, NSSet, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
        UNNotificationAction, UNNotificationActionOptions, UNNotificationCategory,
        UNNotificationCategoryOptions, UNNotificationPresentationOptions,
        UNNotificationRequest, UNNotificationResponse, UNNotificationSound,
        UNNotificationDefaultActionIdentifier,
        UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::io::Write;
    use std::sync::{Mutex, OnceLock};

    const CATEGORY: &str = "sndmail-worker-otp";
    const LINK_CATEGORY: &str = "sndmail-worker-otp-link";
    const LINK_ONLY_CATEGORY: &str = "sndmail-worker-link-only";
    const COPY: &str = "copy-code";
    const FOLLOW: &str = "follow-link";
    const CONTEXT: &str = "sndmail-worker-code";
    const LINK: &str = "sndmail-worker-link";
    const SIGN_IN_LINK: &str = "sndmail-worker-sign-in-link";

    pub(super) fn copy_code(code: &str) {
        if let Ok(mut child) = std::process::Command::new("/usr/bin/pbcopy")
            .stdin(std::process::Stdio::piped()).spawn()
        {
            if let Some(mut input) = child.stdin.take() { let _ = input.write_all(code.as_bytes()); }
            let _ = child.wait();
        }
    }

    struct Ivars;
    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "SndmailWorkerNotificationDelegate"]
        #[ivars = Ivars]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}
        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn userNotificationCenter_willPresentNotification_withCompletionHandler(
                &self, _center: &UNUserNotificationCenter, _notification: &UNNotification,
                completion: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                completion.call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Sound,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn userNotificationCenter_didReceiveNotificationResponse_withCompletionHandler(
                &self, _center: &UNUserNotificationCenter, response: &UNNotificationResponse,
                completion: &block2::DynBlock<dyn Fn()>,
            ) {
                let action = response.actionIdentifier().to_string();
                if action == COPY {
                    let info = response.notification().request().content().userInfo();
                    let key = NSString::from_str(CONTEXT);
                    let key: &AnyObject = &key;
                    let code = info.objectForKey(key).and_then(|v| v.downcast_ref::<NSString>().map(ToString::to_string));
                    if let Some(code) = code {
                        let mut child = std::process::Command::new("/usr/bin/pbcopy")
                            .stdin(std::process::Stdio::piped()).spawn();
                        if let Ok(ref mut child) = child {
                            if let Some(mut input) = child.stdin.take() {
                                let _ = input.write_all(code.as_bytes());
                            }
                            let _ = child.wait();
                        }
                    }
                } else if action == FOLLOW {
                    let info = response.notification().request().content().userInfo();
                    let key = NSString::from_str(SIGN_IN_LINK);
                    let key: &AnyObject = &key;
                    let link = info.objectForKey(key).and_then(|v| v.downcast_ref::<NSString>().map(ToString::to_string));
                    if let Some(link) = link { let _ = std::process::Command::new("/usr/bin/open").arg(link).spawn(); }
                } else if unsafe { &*response.actionIdentifier() == UNNotificationDefaultActionIdentifier } {
                    let info = response.notification().request().content().userInfo();
                    let key = NSString::from_str(LINK);
                    let key: &AnyObject = &key;
                    let link = info.objectForKey(key).and_then(|v| v.downcast_ref::<NSString>().map(ToString::to_string));
                    if let Some(link) = link {
                        let _ = std::process::Command::new("/usr/bin/open").arg(link).spawn();
                    }
                }
                completion.call(());
            }
        }
    );

    impl Delegate {
        fn new() -> Retained<Self> {
            let this = Self::alloc().set_ivars(Ivars);
            unsafe { msg_send![super(this), init] }
        }
    }
    struct Held(#[allow(dead_code)] Retained<Delegate>);
    unsafe impl Send for Held {}
    unsafe impl Sync for Held {}
    static DELEGATE: OnceLock<Held> = OnceLock::new();

    pub(super) async fn authorization_status() -> &'static str {
        let bundle = NSBundle::mainBundle();
        if bundle.bundleIdentifier().is_none() || !bundle.bundlePath().to_string().ends_with(".app") {
            return "not_determined";
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        let tx = Mutex::new(Some(tx));
        let callback = RcBlock::new(move |settings: std::ptr::NonNull<objc2_user_notifications::UNNotificationSettings>| {
            let status = unsafe { settings.as_ref() }.authorizationStatus();
            let name = if status == UNAuthorizationStatus::Authorized || status == UNAuthorizationStatus::Provisional { "authorized" }
                else if status == UNAuthorizationStatus::Denied { "denied" }
                else { "not_determined" };
            if let Some(tx) = tx.lock().ok().and_then(|mut slot| slot.take()) { let _ = tx.send(name); }
        });
        UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&callback);
        match tokio::time::timeout(std::time::Duration::from_secs(5), rx).await {
            Ok(Ok(status)) => status,
            _ => "timeout",
        }
    }

    async fn initialize() -> Result<(), String> {
        if DELEGATE.get().is_some() { return Ok(()); }
        let bundle = NSBundle::mainBundle();
        if bundle.bundleIdentifier().is_none() || !bundle.bundlePath().to_string().ends_with(".app") {
            return Err("worker has no app bundle identity".into());
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let (tx, rx) = tokio::sync::oneshot::channel();
        let tx = Mutex::new(Some(tx));
        let callback = RcBlock::new(move |existing: std::ptr::NonNull<NSSet<UNNotificationCategory>>| {
            let action = UNNotificationAction::actionWithIdentifier_title_options(
                &NSString::from_str(COPY), &NSString::from_str("Copy code"), UNNotificationActionOptions::empty(),
            );
            let follow = UNNotificationAction::actionWithIdentifier_title_options(
                &NSString::from_str(FOLLOW), &NSString::from_str("Follow link"), UNNotificationActionOptions::empty(),
            );
            let category = UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
                &NSString::from_str(CATEGORY), &NSArray::from_retained_slice(&[action.clone()]),
                &NSArray::<NSString>::new(), UNNotificationCategoryOptions::empty(),
            );
            let link_category = UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
                &NSString::from_str(LINK_CATEGORY), &NSArray::from_retained_slice(&[action.clone(), follow.clone()]),
                &NSArray::<NSString>::new(), UNNotificationCategoryOptions::empty(),
            );
            let link_only_category = UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
                &NSString::from_str(LINK_ONLY_CATEGORY), &NSArray::from_retained_slice(&[follow.clone()]),
                &NSArray::<NSString>::new(), UNNotificationCategoryOptions::empty(),
            );
            let mut categories: Vec<Retained<UNNotificationCategory>> = unsafe { existing.as_ref() }
                .allObjects().iter()
                .filter(|item| {
                    let identifier = item.identifier().to_string();
                    identifier != CATEGORY && identifier != LINK_CATEGORY && identifier != LINK_ONLY_CATEGORY
                })
                .map(|item| item.to_owned())
                .collect();
            categories.push(category);
            categories.push(link_category);
            categories.push(link_only_category);
            UNUserNotificationCenter::currentNotificationCenter()
                .setNotificationCategories(&NSSet::from_retained_slice(&categories));
            if let Some(tx) = tx.lock().ok().and_then(|mut slot| slot.take()) { let _ = tx.send(()); }
        });
        center.getNotificationCategoriesWithCompletionHandler(&callback);
        tokio::time::timeout(std::time::Duration::from_secs(5), rx).await
            .map_err(|_| "notification categories timed out".to_string())?
            .map_err(|_| "notification categories unavailable".to_string())?;
        let delegate = Delegate::new();
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        let _ = DELEGATE.set(Held(delegate));
        Ok(())
    }

    async fn permission() -> Result<bool, String> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let tx = Mutex::new(Some(tx));
        let callback = RcBlock::new(move |granted: Bool, error: *mut NSError| {
            let ok = error.is_null() && granted.as_bool();
            if let Some(tx) = tx.lock().ok().and_then(|mut slot| slot.take()) { let _ = tx.send(ok); }
        });
        UNUserNotificationCenter::currentNotificationCenter().requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &callback,
        );
        rx.await.map_err(|_| "notification permission did not answer".to_string())
    }

    pub(super) async fn show(code: Option<&str>, sign_in_link: Option<&str>, sender: &str, account: &str, message: &str, link: &str) -> Result<(), String> {
        initialize().await?;
        if !tokio::time::timeout(std::time::Duration::from_secs(10), permission()).await
            .map_err(|_| "notification permission timed out".to_string())?? { return Err("notification permission denied".into()); }
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(if code.is_some() { "One-time code" } else { "Sign-in link" }));
        content.setBody(&NSString::from_str(&match code {
            Some(code) => format!("{sender}: {code}"),
            None => format!("Sign-in link from {sender}"),
        }));
        let category = match (code.is_some(), sign_in_link.is_some()) {
            (true, true) => LINK_CATEGORY,
            (true, false) => CATEGORY,
            (false, true) => LINK_ONLY_CATEGORY,
            (false, false) => return Err("empty OTP notification".into()),
        };
        content.setCategoryIdentifier(&NSString::from_str(category));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        let info = NSDictionary::from_slices::<NSString>(
            &[&*NSString::from_str(CONTEXT), &*NSString::from_str(LINK), &*NSString::from_str(SIGN_IN_LINK)],
            &[&*NSString::from_str(code.unwrap_or("")), &*NSString::from_str(link), &*NSString::from_str(sign_in_link.unwrap_or(""))],
        );
        unsafe { content.setUserInfo(&Retained::cast_unchecked::<NSDictionary>(info)) };
        let id = format!("sndmail-worker-otp-{:x}", md5::compute(format!("{account}:{message}")));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&id), &content, None,
        );
        let (tx, rx) = tokio::sync::oneshot::channel();
        let tx = Mutex::new(Some(tx));
        let callback = RcBlock::new(move |error: *mut NSError| {
            let ok = error.is_null();
            if let Some(tx) = tx.lock().ok().and_then(|mut slot| slot.take()) { let _ = tx.send(ok); }
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, Some(&callback));
        match tokio::time::timeout(std::time::Duration::from_secs(10), rx).await {
            Ok(Ok(true)) => Ok(()),
            _ => Err("notification center rejected request".into()),
        }
    }

    pub(super) async fn show_mail(sender: &str, subject: &str, account: &str, message: &str, link: &str) -> Result<(), String> {
        initialize().await?;
        if !tokio::time::timeout(std::time::Duration::from_secs(10), permission()).await
            .map_err(|_| "notification permission timed out".to_string())?? { return Err("notification permission denied".into()); }
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&sender.chars().take(160).collect::<String>()));
        content.setBody(&NSString::from_str(&subject.chars().take(200).collect::<String>()));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        let info = NSDictionary::from_slices::<NSString>(&[&*NSString::from_str(LINK)], &[&*NSString::from_str(link)]);
        unsafe { content.setUserInfo(&Retained::cast_unchecked::<NSDictionary>(info)) };
        let id = format!("sndmail-worker-mail-{:x}", md5::compute(format!("{account}:{message}")));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&id), &content, None);
        let (tx, rx) = tokio::sync::oneshot::channel();
        let tx = Mutex::new(Some(tx));
        let callback = RcBlock::new(move |error: *mut NSError| {
            if let Some(tx) = tx.lock().ok().and_then(|mut slot| slot.take()) { let _ = tx.send(error.is_null()); }
        });
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&request, Some(&callback));
        match tokio::time::timeout(std::time::Duration::from_secs(10), rx).await {
            Ok(Ok(true)) => Ok(()),
            _ => Err("notification center rejected request".into()),
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    pub(super) async fn authorization_status() -> &'static str { "not_determined" }
    pub(super) fn copy_code(_code: &str) {}
    pub(super) async fn show(_code: Option<&str>, _sign_in_link: Option<&str>, _sender: &str, _account: &str, _message: &str, _link: &str) -> Result<(), String> {
        Err("native OTP actions require macOS".into())
    }
    pub(super) async fn show_mail(_sender: &str, _subject: &str, _account: &str, _message: &str, _link: &str) -> Result<(), String> {
        Err("native mail notifications require macOS".into())
    }
}

#[cfg(test)]
mod tests {
    use super::{detect, detect_sign_in_link, readable_body};
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct LinkCase { name: String, html: String, context: String, expected_url: Option<String> }

    #[test]
    fn reads_the_code_of_an_html_only_mail_not_its_colours() {
        let html = r##"<style>.x{color:#202124}</style><p style="color:#202124">Your verification code</p><td bgcolor="#884422"><b>517&#8203;</b></td><td>482913</td>"##;
        let body = readable_body(None, Some(html)).unwrap();
        assert_eq!(detect(&body).as_deref(), Some("482913"));
        assert_eq!(readable_body(Some("plain"), Some(html)).as_deref(), Some("plain"));
    }

    #[tokio::test]
    async fn allowing_notifications_clears_the_refusal_on_record() {
        use sqlx::{Connection, Row};
        let mut db = sqlx::SqliteConnection::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE worker_notification_status (id INTEGER PRIMARY KEY CHECK (id = 1), phase TEXT NOT NULL, permission TEXT NOT NULL, error TEXT, updated_at INTEGER NOT NULL DEFAULT (unixepoch()))")
            .execute(&mut db).await.unwrap();
        sqlx::query("INSERT INTO worker_notification_status (id, phase, permission, error) VALUES (1, 'error', 'denied', 'permission_denied')")
            .execute(&mut db).await.unwrap();
        for (permission, phase, error) in [("denied", "error", Some("permission_denied")), ("authorized", "ready", None)] {
            super::record_permission(&mut db, permission).await.unwrap();
            let row = sqlx::query("SELECT phase, permission, error FROM worker_notification_status").fetch_one(&mut db).await.unwrap();
            assert_eq!((row.get::<&str, _>("permission"), row.get::<&str, _>("phase"), row.get::<Option<&str>, _>("error")), (permission, phase, error));
        }
    }

    #[test]
    fn reads_a_code_set_apart_in_an_html_only_mail() {
        let html = "<p>Oder dieser\n Code</p><table><tr><td><b>221818</b></td></tr></table><p>Beides gilt 15 Minuten.</p>";
        assert_eq!(detect(&readable_body(None, Some(html)).unwrap()).as_deref(), Some("221818"));
        assert_eq!(detect(&readable_body(None, Some("<p>Use the code, ref <b>123456</b> was logged</p>")).unwrap()), None);
    }

    #[test]
    fn finds_sign_in_code_but_not_order_number() {
        assert_eq!(detect("Your verification code is 581942").as_deref(), Some("581942"));
        assert_eq!(detect("Order number 581942"), None);
        assert_eq!(detect("Your verification code is 111111"), None);
    }

    #[test]
    fn follows_shared_one_time_sign_in_contract() {
        let cases: Vec<LinkCase> = serde_json::from_str(include_str!("../../../tests/fixtures/sign_in_link_cases.json")).unwrap();
        for case in cases {
            assert_eq!(detect_sign_in_link(&case.html, None, Some(&case.context)), case.expected_url, "{}", case.name);
        }
    }
}
