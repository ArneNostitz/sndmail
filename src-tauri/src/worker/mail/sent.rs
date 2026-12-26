//! Which mail the user actually sent.
//!
//! The From header does not answer that: a server can send mail in the user's
//! name, and one address can both send and receive. The Sent folder does, so
//! every message records whether it was found there (`in_sent`) and the
//! verdict that follows from it (`sent_by_me`). The frontend reads the
//! verdict and never compares addresses while one is on record.
//!
//! `in_sent`: NULL not known yet, then one of the constants below.
//! `sent_by_me`: 1 sent by the user, 0 received, NULL undecided (a draft, or a
//! row from before this existed), for which readers fall back to the address.

use std::collections::HashSet;

use serde_json::Value;
use sqlx::{Row, SqliteConnection};

use super::{db_error, gmail_get, recompute_imap_thread};

pub(super) const NOT_IN_SENT: i64 = 0;
pub(super) const IN_SENT: i64 = 1;
/// Gmail files one message under Sent and Inbox when it transmitted and
/// received it, which is what an app relaying through the account looks like.
pub(super) const IN_SENT_AND_INBOX: i64 = 2;
// 3 is written by the app when the user presses Send. It is certain, so no
// rule here may overrule it.

/// Columns for the `ON CONFLICT` part of a Gmail message upsert.
pub(super) const GMAIL_CONFLICT: &str = "in_sent = CASE WHEN messages.in_sent = 3 THEN 3 ELSE excluded.in_sent END, \
    sent_by_me = CASE WHEN messages.in_sent = 3 THEN 1 ELSE excluded.sent_by_me END";
/// An IMAP inbox copy can be marked as sent by its twin in the Sent folder,
/// and must keep that when its flags are fetched again.
pub(super) const IMAP_CONFLICT: &str = "in_sent = excluded.in_sent, \
    sent_by_me = CASE WHEN messages.sent_by_me = 1 THEN 1 ELSE excluded.sent_by_me END";

/// The account's address and its send-as aliases, lowercased.
pub(super) async fn own_addresses(db: &mut SqliteConnection, account: &str, email: &str) -> Result<HashSet<String>, String> {
    let aliases: Vec<String> = sqlx::query_scalar("SELECT email FROM send_as_aliases WHERE account_id = ?")
        .bind(account).fetch_all(&mut *db).await.map_err(db_error)?;
    Ok(aliases.iter().map(String::as_str).chain([email])
        .map(|address| address.trim().to_lowercase())
        .filter(|address| !address.is_empty())
        .collect())
}

/// Bare, lowercased addresses out of a header value. Splitting on everything
/// an address cannot contain copes with commas inside display names.
fn addresses(header: Option<&str>) -> Vec<String> {
    header.unwrap_or_default()
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '<' | '>' | '"' | '(' | ')' | ':'))
        .map(|token| token.trim_matches('\'').to_lowercase())
        .filter(|token| token.split_once('@').is_some_and(|(local, domain)| !local.is_empty() && domain.contains('.')))
        .collect()
}

fn is_own(address: Option<&str>, own: &HashSet<String>) -> bool {
    address.is_some_and(|address| own.contains(&address.trim().to_lowercase()))
}

/// Whether mail reached anyone besides the user.
pub(super) fn has_other_recipient(recipients: [Option<&str>; 3], own: &HashSet<String>) -> bool {
    recipients.into_iter().flat_map(addresses).any(|address| !own.contains(&address))
}

/// The rule for Gmail. Mirrored in `src/services/accounts/sentByMe.ts`.
///
/// In Sent means the user sent it, with one exception. Gmail also files mail
/// there that an app relayed through the account, and that mail is delivered
/// straight back: it is addressed to nobody but the user, or it sits in the
/// inbox under somebody else's From.
pub(super) fn gmail_sent_by_me(in_sent: i64, from: Option<&str>, recipients: [Option<&str>; 3], own: &HashSet<String>) -> bool {
    let delivered_back = in_sent == IN_SENT_AND_INBOX;
    if in_sent == NOT_IN_SENT { return false; }
    if recipients.into_iter().flat_map(addresses).next().is_none() {
        // Bcc-only mail submitted by a client that stripped the Bcc header
        return is_own(from, own) && !delivered_back;
    }
    has_other_recipient(recipients, own) && (is_own(from, own) || !delivered_back)
}

fn has_label(message: &Value, label: &str) -> bool {
    message["labelIds"].as_array().is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(label)))
}

/// `in_sent` for a Gmail message resource, or `None` for a draft.
pub(super) fn gmail_in_sent(message: &Value) -> Option<i64> {
    if has_label(message, "DRAFT") { return None; }
    Some(match (has_label(message, "SENT"), has_label(message, "INBOX")) {
        (false, _) => NOT_IN_SENT,
        (true, false) => IN_SENT,
        (true, true) => IN_SENT_AND_INBOX,
    })
}

/// `in_sent` and `sent_by_me` for a message in the IMAP folder that carries
/// `label`.
///
/// IMAP has no relaying quirk: a message is in the Sent folder because it was
/// sent. But a message has one folder, so sent mail filed elsewhere loses its
/// proof. Mail from the user to others outside the inbox stays undecided.
pub(super) fn imap_verdict(
    label: &str, is_draft: bool, from: Option<&str>, recipients: [Option<&str>; 3], own: &HashSet<String>,
) -> (Option<i64>, Option<i64>) {
    match label {
        "SENT" => (Some(IN_SENT), Some(1)),
        _ if is_draft || label == "DRAFT" => (None, None),
        "INBOX" | "SPAM" => (Some(NOT_IN_SENT), Some(0)),
        _ if is_own_copy(from, recipients, own) => (Some(NOT_IN_SENT), None),
        _ => (Some(NOT_IN_SENT), Some(0)),
    }
}

/// Whether a message is mail from the user to others: arriving in the inbox it
/// is just their own copy (a Cc to themselves, a list they are on), which is
/// not worth announcing. Mail a server sent in their name to them alone is.
pub(super) fn is_own_copy(from: Option<&str>, recipients: [Option<&str>; 3], own: &HashSet<String>) -> bool {
    is_own(from, own) && has_other_recipient(recipients, own)
}

/// Ids Gmail lists under all of `labels`, whatever their age.
async fn gmail_ids(http: &reqwest::Client, token: &str, labels: &[&str]) -> Result<Vec<String>, String> {
    let mut ids = Vec::new();
    let mut page: Option<String> = None;
    loop {
        let mut path = "/messages?maxResults=500&includeSpamTrash=true".to_owned();
        for label in labels { path.push_str(&format!("&labelIds={label}")); }
        if let Some(token) = &page { path.push_str(&format!("&pageToken={token}")); }
        let response = gmail_get(http, token, &path).await?.ok_or("Gmail message list unavailable")?;
        ids.extend(response["messages"].as_array().into_iter().flatten()
            .filter_map(|message| message["id"].as_str().map(str::to_owned)));
        page = response["nextPageToken"].as_str().map(str::to_owned);
        if page.is_none() { return Ok(ids); }
    }
}

fn fingerprint(own: &HashSet<String>) -> String {
    let mut sorted: Vec<&str> = own.iter().map(String::as_str).collect();
    sorted.sort_unstable();
    sorted.join(",")
}

/// The addresses the stored verdicts were worked out with, if they ever were.
async fn applied_rule(db: &mut SqliteConnection, account: &str) -> Result<Option<String>, String> {
    sqlx::query("CREATE TABLE IF NOT EXISTS worker_sent_rule (account_id TEXT PRIMARY KEY, own_addresses TEXT NOT NULL)")
        .execute(&mut *db).await.map_err(db_error)?;
    sqlx::query_scalar("SELECT own_addresses FROM worker_sent_rule WHERE account_id = ?")
        .bind(account).fetch_optional(&mut *db).await.map_err(db_error)
}

async fn record_rule(db: &mut SqliteConnection, account: &str, own: &HashSet<String>) -> Result<(), String> {
    sqlx::query("INSERT INTO worker_sent_rule (account_id, own_addresses) VALUES (?, ?) ON CONFLICT(account_id) DO UPDATE SET own_addresses = excluded.own_addresses")
        .bind(account).bind(fingerprint(own)).execute(&mut *db).await.map(|_| ()).map_err(db_error)
}

/// Bring a Gmail account's stored mail in line with the rule. Does work only
/// the first time and after the account's aliases change; returns whether
/// anything moved.
pub(super) async fn refresh_gmail(
    db: &mut SqliteConnection,
    http: &reqwest::Client,
    token: &str,
    account: &str,
    own: &HashSet<String>,
) -> Result<bool, String> {
    let applied = applied_rule(db, account).await?;
    if applied.as_deref() == Some(fingerprint(own).as_str()) { return Ok(false); }
    let first_time = applied.is_none();

    // Rows stored before the column existed: three cheap listings name every
    // one of them, where re-fetching the mailbox would take hours of quota.
    let mut known = Vec::new();
    let mut drafts = HashSet::new();
    if first_time {
        for id in gmail_ids(http, token, &["SENT"]).await? { known.push((id, IN_SENT)); }
        for id in gmail_ids(http, token, &["SENT", "INBOX"]).await? { known.push((id, IN_SENT_AND_INBOX)); }
        drafts.extend(gmail_ids(http, token, &["DRAFT"]).await?);
    }

    sqlx::query("BEGIN IMMEDIATE").execute(&mut *db).await.map_err(db_error)?;
    let result = async {
        for (id, in_sent) in &known {
            sqlx::query("UPDATE messages SET in_sent = ? WHERE account_id = ? AND id = ? AND COALESCE(in_sent, -1) NOT IN (?, 3)")
                .bind(in_sent).bind(account).bind(id).bind(in_sent).execute(&mut *db).await.map_err(db_error)?;
        }
        // Whatever the listings did not name was not sent. Only rows carrying
        // one of the user's addresses need that spelled out: for the rest the
        // readers' fallback already says "received".
        let unnamed = if first_time {
            sqlx::query("SELECT id, from_address FROM messages WHERE account_id = ? AND in_sent IS NULL")
                .bind(account).fetch_all(&mut *db).await.map_err(db_error)?
        } else { Vec::new() };
        for row in unnamed {
            let id: String = row.get("id");
            if drafts.contains(&id) || !is_own(row.get::<Option<&str>, _>("from_address"), own) { continue; }
            sqlx::query("UPDATE messages SET in_sent = 0, sent_by_me = 0 WHERE account_id = ? AND id = ?")
                .bind(account).bind(&id).execute(&mut *db).await.map_err(db_error)?;
        }
        let sent = sqlx::query("SELECT id, in_sent, sent_by_me, from_address, to_addresses, cc_addresses, bcc_addresses FROM messages WHERE account_id = ? AND in_sent IN (1, 2)")
            .bind(account).fetch_all(&mut *db).await.map_err(db_error)?;
        for row in sent {
            let verdict = gmail_sent_by_me(row.get("in_sent"), row.get("from_address"),
                [row.get("to_addresses"), row.get("cc_addresses"), row.get("bcc_addresses")], own) as i64;
            if row.get::<Option<i64>, _>("sent_by_me") == Some(verdict) { continue; }
            sqlx::query("UPDATE messages SET sent_by_me = ? WHERE account_id = ? AND id = ?")
                .bind(verdict).bind(account).bind(row.get::<String, _>("id")).execute(&mut *db).await.map_err(db_error)?;
        }
        sqlx::query("DELETE FROM thread_labels WHERE account_id = ? AND label_id = 'SENT' AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.account_id = thread_labels.account_id AND m.thread_id = thread_labels.thread_id AND m.in_sent > 0 AND m.sent_by_me = 1 AND NOT EXISTS (SELECT 1 FROM trashed_messages b WHERE b.account_id = m.account_id AND b.message_id = m.id))")
            .bind(account).execute(&mut *db).await.map_err(db_error)?;
        sqlx::query("INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) SELECT DISTINCT m.account_id, m.thread_id, 'SENT' FROM messages m WHERE m.account_id = ? AND m.in_sent > 0 AND m.sent_by_me = 1 AND NOT EXISTS (SELECT 1 FROM trashed_messages b WHERE b.account_id = m.account_id AND b.message_id = m.id)")
            .bind(account).execute(&mut *db).await.map_err(db_error)?;
        record_rule(db, account, own).await?;
        Ok::<(), String>(())
    }.await;
    finish(db, result).await?;
    Ok(true)
}

/// The same for an IMAP account, where the folder is on record already.
/// `synced` says whether this cycle stored anything new.
pub(super) async fn refresh_imap(db: &mut SqliteConnection, account: &str, own: &HashSet<String>, synced: bool) -> Result<bool, String> {
    let outdated = applied_rule(db, account).await?.as_deref() != Some(fingerprint(own).as_str());
    if !outdated && !synced { return Ok(false); }
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *db).await.map_err(db_error)?;
    let result = async {
        let mut changed = 0;
        // A message sent from here is stored at once under a local id. When
        // the server's copy arrives the local one is a duplicate of it.
        let local = sqlx::query("SELECT id, thread_id, message_id_header FROM messages WHERE account_id = ? AND id GLOB 'imap-sent-*' AND message_id_header IS NOT NULL")
            .bind(account).fetch_all(&mut *db).await.map_err(db_error)?;
        for row in local {
            let header: String = row.get("message_id_header");
            let bare = header.trim().trim_matches(&['<', '>'][..]);
            let on_server: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages m JOIN labels l ON l.account_id = m.account_id AND l.imap_folder_path = m.imap_folder AND l.id = 'SENT' WHERE m.account_id = ? AND m.message_id_header IN (?, ?)")
                .bind(account).bind(bare).bind(format!("<{bare}>")).fetch_one(&mut *db).await.map_err(db_error)?;
            if on_server == 0 { continue; }
            sqlx::query("DELETE FROM messages WHERE account_id = ? AND id = ?")
                .bind(account).bind(row.get::<String, _>("id")).execute(&mut *db).await.map_err(db_error)?;
            recompute_imap_thread(db, account, row.get("thread_id")).await?;
            changed += 1;
        }
        if outdated {
            let stored = sqlx::query("SELECT m.id, m.in_sent, m.sent_by_me, m.from_address, m.to_addresses, m.cc_addresses, m.bcc_addresses, \
                    CASE WHEN m.imap_folder IS NULL THEN 'SENT' ELSE COALESCE((SELECT l.id FROM labels l WHERE l.account_id = m.account_id AND l.imap_folder_path = m.imap_folder LIMIT 1), '') END AS label \
                FROM messages m WHERE m.account_id = ? AND (m.imap_folder IS NOT NULL OR m.id GLOB 'imap-sent-*')")
                .bind(account).fetch_all(&mut *db).await.map_err(db_error)?;
            for row in stored {
                let label: String = row.get("label");
                let from: Option<String> = row.get("from_address");
                // The rest already read as received
                if label != "SENT" && !is_own(from.as_deref(), own) { continue; }
                let before: (Option<i64>, Option<i64>) = (row.get("in_sent"), row.get("sent_by_me"));
                if before == (Some(3), Some(1)) { continue; }
                let after = imap_verdict(&label, false, from.as_deref(),
                    [row.get("to_addresses"), row.get("cc_addresses"), row.get("bcc_addresses")], own);
                if before == after { continue; }
                changed += sqlx::query("UPDATE messages SET in_sent = ?, sent_by_me = ? WHERE account_id = ? AND id = ?")
                    .bind(after.0).bind(after.1).bind(account).bind(row.get::<String, _>("id"))
                    .execute(&mut *db).await.map_err(db_error)?.rows_affected();
            }
            record_rule(db, account, own).await?;
        }
        // A copy that came back to the inbox is the same mail as the one in
        // Sent, so it was sent by the user too.
        changed += sqlx::query("UPDATE messages SET sent_by_me = 1 WHERE account_id = ? AND sent_by_me = 0 AND message_id_header IN (SELECT message_id_header FROM messages WHERE account_id = ? AND in_sent = 1 AND message_id_header <> '')")
            .bind(account).bind(account).execute(&mut *db).await.map_err(db_error)?.rows_affected();
        Ok::<bool, String>(changed > 0)
    }.await;
    finish(db, result).await
}

async fn finish<T>(db: &mut SqliteConnection, result: Result<T, String>) -> Result<T, String> {
    match result {
        Ok(value) => { sqlx::query("COMMIT").execute(&mut *db).await.map_err(db_error)?; Ok(value) }
        Err(error) => { let _ = sqlx::query("ROLLBACK").execute(&mut *db).await; Err(error) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn own() -> HashSet<String> {
        ["me@noria.test", "me@matchmii.test"].map(str::to_owned).into()
    }

    fn sent(in_sent: i64, from: &str, to: &str) -> bool {
        gmail_sent_by_me(in_sent, Some(from), [Some(to), None, None], &own())
    }

    #[test]
    fn the_sent_folder_decides_not_the_from_header() {
        assert!(sent(IN_SENT, "me@matchmii.test", "Customer <c@x.test>"));
        assert!(!sent(NOT_IN_SENT, "me@matchmii.test", "Customer <c@x.test>"));
        // An address not registered as an alias, sent from another mail client
        assert!(sent(IN_SENT, "other@matchmii.test", "c@x.test"));
        // A Cc to oneself lands in the inbox too and is still sent
        assert!(gmail_sent_by_me(IN_SENT_AND_INBOX, Some("Me@Noria.test"), [Some("c@x.test"), Some("me@noria.test"), None], &own()));
    }

    #[test]
    fn mail_an_app_relayed_back_to_the_user_was_received() {
        assert!(!sent(IN_SENT_AND_INBOX, "me@noria.test", "\"Me, Myself\" <me@noria.test>"));
        assert!(!sent(IN_SENT_AND_INBOX, "hello@matchmii.test", "me@noria.test"));
        assert!(!sent(IN_SENT_AND_INBOX, "hello@matchmii.test", "undisclosed-recipients:;"));
        // Archiving it must not turn it into sent mail
        assert!(!sent(IN_SENT, "me@noria.test", "me@noria.test"));
    }

    #[test]
    fn a_bcc_only_mail_counts_as_sent() {
        assert!(sent(IN_SENT, "me@noria.test", "undisclosed-recipients:;"));
        assert!(gmail_sent_by_me(IN_SENT, Some("me@noria.test"), [None, None, Some("c@x.test")], &own()));
    }

    #[test]
    fn drafts_stay_undecided() {
        assert_eq!(gmail_in_sent(&serde_json::json!({"labelIds": ["DRAFT"]})), None);
        assert_eq!(gmail_in_sent(&serde_json::json!({"labelIds": ["SENT", "INBOX"]})), Some(IN_SENT_AND_INBOX));
        assert_eq!(gmail_in_sent(&serde_json::json!({})), Some(NOT_IN_SENT));
    }

    #[test]
    fn imap_trusts_the_folder_and_doubts_only_filed_away_mail() {
        let verdict = |label: &str, to: &str| imap_verdict(label, false, Some("me@matchmii.test"), [Some(to), None, None], &own());
        assert_eq!(verdict("SENT", "me@noria.test"), (Some(1), Some(1)));
        assert_eq!(verdict("INBOX", "c@x.test"), (Some(0), Some(0)));
        assert_eq!(verdict("archive", "me@noria.test"), (Some(0), Some(0)));
        assert_eq!(verdict("archive", "c@x.test"), (Some(0), None));
        assert_eq!(verdict("DRAFT", "c@x.test"), (None, None));
    }

    #[test]
    fn only_a_copy_of_mail_to_others_is_silenced() {
        assert!(is_own_copy(Some("me@noria.test"), [Some("c@x.test"), Some("me@noria.test"), None], &own()));
        assert!(!is_own_copy(Some("me@noria.test"), [Some("me@noria.test"), None, None], &own()));
        assert!(!is_own_copy(Some("c@x.test"), [Some("me@noria.test"), None, None], &own()));
    }

    async fn mailbox() -> SqliteConnection {
        use sqlx::Connection;
        let mut db = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for statement in [
            "CREATE TABLE messages(id TEXT, account_id TEXT, thread_id TEXT, from_address TEXT, to_addresses TEXT, cc_addresses TEXT, bcc_addresses TEXT, date INTEGER, is_read INTEGER DEFAULT 1, is_starred INTEGER DEFAULT 0, message_id_header TEXT, imap_folder TEXT, in_sent INTEGER, sent_by_me INTEGER)",
            "CREATE TABLE threads(id TEXT, account_id TEXT, message_count INTEGER, last_message_at INTEGER, is_read INTEGER, is_starred INTEGER, has_attachments INTEGER)",
            "CREATE TABLE thread_labels(account_id TEXT, thread_id TEXT, label_id TEXT, PRIMARY KEY(account_id, thread_id, label_id))",
            "CREATE TABLE labels(id TEXT, account_id TEXT, imap_folder_path TEXT)",
            "CREATE TABLE attachments(id TEXT, account_id TEXT, message_id TEXT)",
            "CREATE TABLE trashed_messages(account_id TEXT, message_id TEXT, PRIMARY KEY(account_id, message_id))",
            "INSERT INTO labels VALUES('INBOX','a','INBOX'),('SENT','a','Sent')",
        ] { sqlx::query(statement).execute(&mut db).await.unwrap(); }
        db
    }

    async fn add(db: &mut SqliteConnection, id: &str, thread: &str, to: &str, header: &str, folder: Option<&str>) {
        sqlx::query("INSERT INTO messages(id, account_id, thread_id, from_address, to_addresses, date, message_id_header, imap_folder) VALUES(?, 'a', ?, 'me@noria.test', ?, 1, ?, ?)")
            .bind(id).bind(thread).bind(to).bind(header).bind(folder).execute(&mut *db).await.unwrap();
        sqlx::query("INSERT INTO threads(id, account_id) SELECT ?, 'a' WHERE NOT EXISTS (SELECT 1 FROM threads WHERE id = ?)")
            .bind(thread).bind(thread).execute(&mut *db).await.unwrap();
    }

    async fn verdict(db: &mut SqliteConnection, id: &str) -> Option<i64> {
        sqlx::query_scalar("SELECT sent_by_me FROM messages WHERE id = ?").bind(id).fetch_one(&mut *db).await.unwrap()
    }

    #[tokio::test]
    async fn an_imap_mailbox_is_put_right_once() {
        let mut db = mailbox().await;
        add(&mut db, "sent", "t1", "c@x.test", "sent@x", Some("Sent")).await;
        add(&mut db, "copy", "t1", "c@x.test", "sent@x", Some("INBOX")).await;
        add(&mut db, "relayed", "t2", "me@noria.test", "relayed@x", Some("INBOX")).await;
        add(&mut db, "filed", "t3", "c@x.test", "filed@x", Some("Customers")).await;
        // Sent from the app: the server's copy of the first has arrived
        add(&mut db, "imap-sent-1", "imap-sent-1", "c@x.test", "<sent@x>", None).await;
        add(&mut db, "imap-sent-2", "imap-sent-2", "c@x.test", "<pending@x>", None).await;

        assert!(refresh_imap(&mut db, "a", &own(), false).await.unwrap());
        assert_eq!(verdict(&mut db, "sent").await, Some(1));
        assert_eq!(verdict(&mut db, "copy").await, Some(1));
        assert_eq!(verdict(&mut db, "relayed").await, Some(0));
        assert_eq!(verdict(&mut db, "filed").await, None);
        assert_eq!(verdict(&mut db, "imap-sent-2").await, Some(1));
        let left: Vec<String> = sqlx::query_scalar("SELECT id FROM threads ORDER BY id").fetch_all(&mut db).await.unwrap();
        assert_eq!(left, ["imap-sent-2", "t1", "t2", "t3"]);

        assert!(!refresh_imap(&mut db, "a", &own(), false).await.unwrap());
        assert!(!refresh_imap(&mut db, "a", &own(), true).await.unwrap());
    }
}
