//! Whether a mail rule asks to be told about a mail. The app carries out the
//! rules; the helper only needs this one action, because it is what notifies.
//! Matching follows `messageMatchesFilter` in `services/filters/filterEngine.ts`.

use serde::Deserialize;
use sqlx::{Row, SqliteConnection};

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Criteria { from: String, to: String, subject: String, body: String, has_attachment: bool }

#[derive(Default, Deserialize)]
#[serde(default)]
struct Actions { notify: bool }

#[derive(Default)]
struct Mail { from_name: String, from_address: String, to: String, subject: String, body: String, has_attachment: bool }

fn is_full_address(text: &str) -> bool {
    let Some((local, domain)) = text.split_once('@') else { return false };
    let plain = |part: &str| !part.is_empty() && !part.contains(|c: char| c.is_whitespace() || matches!(c, '@' | '<' | '>'));
    plain(local) && plain(domain) && domain.split_once('.').is_some_and(|(name, rest)| !name.is_empty() && !rest.is_empty())
}

fn matches(mail: &Mail, criteria: &Criteria) -> bool {
    let has = |text: &str, part: &str| text.to_lowercase().contains(&part.to_lowercase());
    let from = criteria.from.trim();
    let from_matches = if is_full_address(from) {
        mail.from_address.trim().to_lowercase() == from.to_lowercase()
    } else {
        has(&format!("{} {}", mail.from_name, mail.from_address), from)
    };
    from_matches
        && has(&mail.to, &criteria.to)
        && has(&mail.subject, &criteria.subject)
        && has(&mail.body, &criteria.body)
        && (!criteria.has_attachment || mail.has_attachment)
}

pub(super) async fn ask_to_notify(db: &mut SqliteConnection, account: &str, message: &str) -> Result<bool, String> {
    let error = |e: sqlx::Error| format!("mail rules: {e}");
    let rules: Vec<(String, String)> = sqlx::query_as("SELECT criteria_json, actions_json FROM filter_rules WHERE account_id = ? AND is_enabled = 1")
        .bind(account).fetch_all(&mut *db).await.map_err(error)?;
    let criteria: Vec<Criteria> = rules.iter()
        .filter(|(_, actions)| serde_json::from_str::<Actions>(actions).is_ok_and(|a| a.notify))
        .filter_map(|(criteria, _)| serde_json::from_str(criteria).ok())
        .collect();
    if criteria.is_empty() { return Ok(false); }
    let Some(row) = sqlx::query("SELECT COALESCE(from_name, '') AS from_name, COALESCE(from_address, '') AS from_address, COALESCE(to_addresses, '') AS to_addresses, \
            COALESCE(subject, '') AS subject, COALESCE(body_text, '') || ' ' || COALESCE(body_html, '') AS body, \
            EXISTS (SELECT 1 FROM attachments WHERE account_id = messages.account_id AND message_id = messages.id) AS has_attachment \
            FROM messages WHERE account_id = ? AND id = ?")
        .bind(account).bind(message).fetch_optional(&mut *db).await.map_err(error)? else { return Ok(false) };
    let mail = Mail {
        from_name: row.get("from_name"), from_address: row.get("from_address"), to: row.get("to_addresses"),
        subject: row.get("subject"), body: row.get("body"), has_attachment: row.get::<i64, _>("has_attachment") != 0,
    };
    Ok(criteria.iter().any(|c| matches(&mail, c)))
}

#[cfg(test)]
mod tests {
    use sqlx::Connection;

    #[tokio::test]
    async fn asks_only_for_mail_an_enabled_notify_rule_matches() {
        let mut db = sqlx::SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for sql in [
            "CREATE TABLE filter_rules (account_id TEXT, is_enabled INTEGER, criteria_json TEXT, actions_json TEXT)",
            "CREATE TABLE attachments (account_id TEXT, message_id TEXT)",
            "CREATE TABLE messages (account_id TEXT, id TEXT, from_name TEXT, from_address TEXT, to_addresses TEXT, subject TEXT, body_text TEXT, body_html TEXT)",
            "INSERT INTO messages VALUES ('a', 'm', 'Bob', 'Bob@x.com', NULL, 'Invoice 7', 'hello', NULL)",
        ] { sqlx::query(sql).execute(&mut db).await.unwrap(); }
        let notify = r#"{"notify":true,"archive":true}"#;
        for (account, enabled, criteria, actions, expected) in [
            ("a", 1, r#"{"from":"bob@x.com"}"#, notify, true),
            ("a", 1, r#"{"from":"bob@x.com","subject":"invoice"}"#, notify, true),
            ("a", 1, r#"{"from":"ob@x.com"}"#, notify, false),
            ("a", 1, r#"{"from":"@x.com"}"#, notify, true),
            ("a", 1, r#"{"from":"bob@x.com","hasAttachment":true}"#, notify, false),
            ("a", 1, r#"{"body":"HELLO"}"#, notify, true),
            ("a", 1, r#"{"from":"bob@x.com"}"#, r#"{"addTask":true}"#, false),
            ("a", 0, r#"{"from":"bob@x.com"}"#, notify, false),
            ("b", 1, r#"{"from":"bob@x.com"}"#, notify, false),
            ("a", 1, "broken", notify, false),
        ] {
            sqlx::query("DELETE FROM filter_rules").execute(&mut db).await.unwrap();
            sqlx::query("INSERT INTO filter_rules VALUES (?, ?, ?, ?)")
                .bind(account).bind(enabled).bind(criteria).bind(actions).execute(&mut db).await.unwrap();
            assert_eq!(super::ask_to_notify(&mut db, "a", "m").await.unwrap(), expected, "{criteria}");
        }
    }
}
