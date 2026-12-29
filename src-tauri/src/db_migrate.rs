//! One schema migration as one real transaction.
//!
//! The SQL plugin runs every `execute()` on whichever pooled connection is
//! free, so BEGIN, the statements and COMMIT sent from the frontend could land
//! on different ones: the open transaction on the first then locked out the
//! statements on the second, and the app reported "database is locked" at the
//! first start after an update. Here all of it runs on one connection of its own.

use std::path::Path;
use std::time::Duration;

use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, SqliteConnection};
use tauri::Manager;

/// The mail helper keeps running while the app updates and may be storing a
/// long sync, so wait for it instead of giving up after the usual 5 seconds.
const LOCK_WAIT: Duration = Duration::from_secs(60);

#[tauri::command]
pub async fn db_apply_migration(
    app: tauri::AppHandle,
    version: i64,
    description: String,
    statements: Vec<String>,
) -> Result<bool, String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("find sndmail data directory: {error}"))?;
    apply(&directory.join("sndmail.db"), version, &description, &statements, LOCK_WAIT).await
}

/// Returns false when another window or process had already applied it.
async fn apply(
    database: &Path,
    version: i64,
    description: &str,
    statements: &[String],
    lock_wait: Duration,
) -> Result<bool, String> {
    let options = SqliteConnectOptions::new()
        .filename(database)
        .create_if_missing(false)
        .busy_timeout(lock_wait);
    let mut db = SqliteConnection::connect_with(&options)
        .await
        .map_err(|error| format!("open mail database: {error}"))?;
    let result = apply_on(&mut db, version, description, statements).await;
    if result.is_err() {
        // Already rolled back when COMMIT or SQLite itself ended the transaction.
        let _ = sqlx::query("ROLLBACK").execute(&mut db).await;
    }
    let _ = db.close().await;
    result.map_err(|error| format!("migration {version}: {error}"))
}

async fn apply_on(
    db: &mut SqliteConnection,
    version: i64,
    description: &str,
    statements: &[String],
) -> Result<bool, sqlx::Error> {
    // IMMEDIATE takes the write lock now, where SQLite honours the wait. A plain
    // BEGIN takes it at the first write, which can be refused without waiting.
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *db).await?;
    let applied: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _migrations WHERE version = ?")
        .bind(version)
        .fetch_one(&mut *db)
        .await?;
    if applied > 0 {
        sqlx::query("ROLLBACK").execute(&mut *db).await?;
        return Ok(false);
    }
    for statement in statements {
        match sqlx::query(statement).execute(&mut *db).await {
            Ok(_) => {}
            // Left by an older version that applied a migration only in part.
            Err(error) if error.to_string().contains("duplicate column") => {
                log::warn!("migration {version}: skipping a column that exists: {error}");
            }
            Err(error) => return Err(error),
        }
    }
    sqlx::query("INSERT INTO _migrations (version, description) VALUES (?, ?)")
        .bind(version)
        .bind(description)
        .execute(&mut *db)
        .await?;
    sqlx::query("COMMIT").execute(&mut *db).await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TestDb(PathBuf);

    impl TestDb {
        async fn new(name: &str) -> Self {
            let path = std::env::temp_dir()
                .join(format!("sndmail-migrate-{name}-{}.db", std::process::id()));
            let _ = std::fs::remove_file(&path);
            let test = Self(path);
            let mut db = test.open().await;
            sqlx::query("CREATE TABLE _migrations (version INTEGER PRIMARY KEY, description TEXT)")
                .execute(&mut db)
                .await
                .unwrap();
            sqlx::query("CREATE TABLE tasks (id TEXT)").execute(&mut db).await.unwrap();
            test
        }

        async fn open(&self) -> SqliteConnection {
            let options = SqliteConnectOptions::new()
                .filename(&self.0)
                .create_if_missing(true)
                .busy_timeout(Duration::from_millis(100));
            SqliteConnection::connect_with(&options).await.unwrap()
        }

        async fn count(&self, sql: &str) -> i64 {
            sqlx::query_scalar(sql).fetch_one(&mut self.open().await).await.unwrap()
        }
    }

    impl Drop for TestDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    const COLUMNS: &str = "SELECT COUNT(*) FROM pragma_table_info('tasks')";
    const VERSIONS: &str = "SELECT COUNT(*) FROM _migrations";

    fn sql(statements: &[&str]) -> Vec<String> {
        statements.iter().map(|s| s.to_string()).collect()
    }

    #[tokio::test]
    async fn waits_for_another_writer_instead_of_failing() {
        let test = TestDb::new("wait").await;
        let mut helper = test.open().await;
        sqlx::query("BEGIN IMMEDIATE").execute(&mut helper).await.unwrap();
        let path = test.0.clone();
        let migration = tokio::spawn(async move {
            let add = sql(&["ALTER TABLE tasks ADD COLUMN due INTEGER"]);
            apply(&path, 1, "due", &add, Duration::from_secs(20)).await
        });
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert!(!migration.is_finished());
        sqlx::query("COMMIT").execute(&mut helper).await.unwrap();
        assert_eq!(migration.await.unwrap(), Ok(true));
        assert_eq!(test.count(COLUMNS).await, 2);
        assert_eq!(test.count(VERSIONS).await, 1);
    }

    #[tokio::test]
    async fn a_failed_migration_leaves_nothing_behind_and_no_lock() {
        let test = TestDb::new("rollback").await;
        let bad = sql(&["ALTER TABLE tasks ADD COLUMN due INTEGER", "UPDATE missing SET x = 1"]);
        let error = apply(&test.0, 1, "bad", &bad, LOCK_WAIT).await.unwrap_err();
        assert!(error.contains("migration 1"), "{error}");
        assert_eq!(test.count(COLUMNS).await, 1);
        assert_eq!(test.count(VERSIONS).await, 0);
        let good = sql(&["ALTER TABLE tasks ADD COLUMN due INTEGER"]);
        assert_eq!(apply(&test.0, 1, "good", &good, Duration::from_millis(100)).await, Ok(true));
    }

    #[tokio::test]
    async fn two_windows_apply_a_migration_once() {
        let test = TestDb::new("twice").await;
        let add = sql(&["INSERT INTO tasks (id) VALUES ('a')"]);
        let (one, two) = tokio::join!(
            apply(&test.0, 1, "x", &add, LOCK_WAIT),
            apply(&test.0, 1, "x", &add, LOCK_WAIT)
        );
        assert_ne!(one.unwrap(), two.unwrap());
        assert_eq!(test.count("SELECT COUNT(*) FROM tasks").await, 1);
    }

    #[tokio::test]
    async fn a_column_that_is_already_there_is_skipped() {
        let test = TestDb::new("column").await;
        let add = sql(&["ALTER TABLE tasks ADD COLUMN id TEXT", "INSERT INTO tasks (id) VALUES ('a')"]);
        assert_eq!(apply(&test.0, 1, "x", &add, LOCK_WAIT).await, Ok(true));
        assert_eq!(test.count("SELECT COUNT(*) FROM tasks").await, 1);
    }
}
