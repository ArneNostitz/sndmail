//! Single messages in Trash.
//!
//! Labels are stored per conversation, so a conversation with one deleted
//! message used to be filed under Trash as a whole. `trashed_messages` names
//! the messages binned on their own; a conversation that is in Trash entirely
//! carries the TRASH label and has no rows there.

use serde_json::Value;
use sqlx::SqliteConnection;

use super::db_error;

fn in_trash(message: &Value) -> bool {
    message["labelIds"].as_array().is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some("TRASH")))
}

/// The messages that describe a Gmail conversation: what is left of it, or all
/// of it when everything is in Trash. The second list is what was binned.
pub(super) fn split(messages: &[Value]) -> (Vec<&Value>, Vec<&Value>) {
    let (binned, kept): (Vec<_>, Vec<_>) = messages.iter().partition(|m| in_trash(m));
    if kept.is_empty() { (binned, Vec::new()) } else { (kept, binned) }
}

pub(super) async fn record_gmail(
    db: &mut SqliteConnection,
    account: &str,
    thread: &str,
    binned: &[&Value],
) -> Result<(), String> {
    clear(db, account, thread).await?;
    for id in binned.iter().filter_map(|m| m["id"].as_str()) {
        sqlx::query("INSERT OR IGNORE INTO trashed_messages (account_id, message_id) VALUES (?, ?)")
            .bind(account).bind(id).execute(&mut *db).await.map_err(db_error)?;
    }
    Ok(())
}

async fn clear(db: &mut SqliteConnection, account: &str, thread: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM trashed_messages WHERE account_id = ?1 AND message_id IN (SELECT id FROM messages WHERE account_id = ?1 AND thread_id = ?2)")
        .bind(account).bind(thread).execute(&mut *db).await.map(|_| ()).map_err(db_error)
}

/// IMAP says where a message is by its folder. Runs after the conversation's
/// labels and totals were rebuilt from all folders, and takes the binned part
/// out of them again. A message moved out of Trash comes back under a new id,
/// so a row here never has to be withdrawn for one.
pub(super) async fn settle_imap(
    db: &mut SqliteConnection,
    account: &str,
    thread: &str,
) -> Result<(), String> {
    const IN_TRASH_FOLDER: &str = "imap_folder IN (SELECT imap_folder_path FROM labels WHERE account_id = ?1 AND id = 'TRASH' AND imap_folder_path IS NOT NULL)";
    let elsewhere: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM messages WHERE account_id = ?1 AND thread_id = ?2 AND (imap_folder IS NULL OR NOT {IN_TRASH_FOLDER})"))
        .bind(account).bind(thread).fetch_one(&mut *db).await.map_err(db_error)?;
    if elsewhere == 0 {
        return clear(db, account, thread).await;
    }
    sqlx::query(&format!(
        "INSERT OR IGNORE INTO trashed_messages (account_id, message_id) SELECT account_id, id FROM messages WHERE account_id = ?1 AND thread_id = ?2 AND {IN_TRASH_FOLDER}"))
        .bind(account).bind(thread).execute(&mut *db).await.map_err(db_error)?;
    let binned = "SELECT message_id FROM trashed_messages WHERE account_id = ?1";
    let mixed: i64 = sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM messages WHERE account_id = ?1 AND thread_id = ?2 AND id IN ({binned}))
            AND EXISTS (SELECT 1 FROM messages WHERE account_id = ?1 AND thread_id = ?2 AND id NOT IN ({binned}))"))
        .bind(account).bind(thread).fetch_one(&mut *db).await.map_err(db_error)?;
    if mixed == 0 {
        return Ok(());
    }
    let kept = format!("FROM messages m WHERE m.account_id = ?1 AND m.thread_id = ?2 AND m.id NOT IN ({binned})");
    sqlx::query(&format!(
        "UPDATE threads SET message_count = (SELECT COUNT(*) {kept}),
            last_message_at = (SELECT MAX(m.date) {kept}),
            snippet = (SELECT m.snippet {kept} ORDER BY m.date DESC, m.id DESC LIMIT 1),
            is_read = NOT EXISTS (SELECT 1 {kept} AND m.is_read = 0),
            is_starred = EXISTS (SELECT 1 {kept} AND m.is_starred = 1),
            has_attachments = EXISTS (SELECT 1 {kept} AND EXISTS (SELECT 1 FROM attachments a WHERE a.account_id = m.account_id AND a.message_id = m.id))
         WHERE account_id = ?1 AND id = ?2"))
        .bind(account).bind(thread).execute(&mut *db).await.map_err(db_error)?;
    sqlx::query("DELETE FROM thread_labels WHERE account_id = ?1 AND thread_id = ?2 AND (label_id = 'TRASH'
            OR (label_id = 'UNREAD' AND (SELECT is_read FROM threads WHERE account_id = ?1 AND id = ?2) = 1)
            OR (label_id = 'STARRED' AND (SELECT is_starred FROM threads WHERE account_id = ?1 AND id = ?2) = 0))")
        .bind(account).bind(thread).execute(&mut *db).await.map_err(db_error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{settle_imap, split};
    use serde_json::json;
    use sqlx::{Connection, SqliteConnection};

    #[test]
    fn a_conversation_is_described_by_what_was_not_deleted() {
        let messages = [
            json!({"id": "gone", "labelIds": ["TRASH"]}),
            json!({"id": "reply", "labelIds": ["SENT"]}),
        ];
        let (shown, binned) = split(&messages);
        assert_eq!(shown[0]["id"], "reply");
        assert_eq!((shown.len(), binned.len()), (1, 1));

        let (shown, binned) = split(&messages[..1]);
        assert_eq!(shown[0]["id"], "gone");
        assert!(binned.is_empty());
    }

    #[tokio::test]
    async fn an_imap_message_in_trash_leaves_its_conversation_in_place() {
        let mut db = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for sql in [
            "CREATE TABLE threads (id TEXT, account_id TEXT, snippet TEXT, last_message_at INTEGER, message_count INTEGER, is_read INTEGER, is_starred INTEGER, has_attachments INTEGER)",
            "CREATE TABLE messages (id TEXT, account_id TEXT, thread_id TEXT, imap_folder TEXT, snippet TEXT, date INTEGER, is_read INTEGER, is_starred INTEGER, PRIMARY KEY (account_id, id))",
            "CREATE TABLE attachments (account_id TEXT, message_id TEXT)",
            "CREATE TABLE labels (id TEXT, account_id TEXT, imap_folder_path TEXT)",
            "CREATE TABLE thread_labels (account_id TEXT, thread_id TEXT, label_id TEXT)",
            "CREATE TABLE trashed_messages (account_id TEXT, message_id TEXT, PRIMARY KEY (account_id, message_id))",
            "INSERT INTO labels VALUES ('TRASH', 'a', 'Bin'), ('SENT', 'a', 'Sent')",
            "INSERT INTO threads VALUES ('t', 'a', 'theirs', 2, 2, 0, 0, 0)",
            "INSERT INTO messages VALUES ('reply', 'a', 't', 'Sent', 'mine', 1, 1, 0), ('gone', 'a', 't', 'Bin', 'theirs', 2, 0, 0)",
            "INSERT INTO thread_labels VALUES ('a', 't', 'SENT'), ('a', 't', 'TRASH'), ('a', 't', 'UNREAD')",
        ] {
            sqlx::query(sql).execute(&mut db).await.unwrap();
        }
        settle_imap(&mut db, "a", "t").await.unwrap();

        let binned: Vec<String> = sqlx::query_scalar("SELECT message_id FROM trashed_messages").fetch_all(&mut db).await.unwrap();
        assert_eq!(binned, ["gone"]);
        let labels: Vec<String> = sqlx::query_scalar("SELECT label_id FROM thread_labels").fetch_all(&mut db).await.unwrap();
        assert_eq!(labels, ["SENT"]);
        let row: (String, i64, i64) = sqlx::query_as("SELECT snippet, message_count, last_message_at FROM threads").fetch_one(&mut db).await.unwrap();
        assert_eq!(row, ("mine".to_owned(), 1, 1));

        // Once the rest follows, the conversation is in Trash as a whole again
        sqlx::query("UPDATE messages SET imap_folder = 'Bin'").execute(&mut db).await.unwrap();
        settle_imap(&mut db, "a", "t").await.unwrap();
        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM trashed_messages").fetch_one(&mut db).await.unwrap();
        assert_eq!(left, 0);
    }
}
