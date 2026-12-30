//! What task sync needs from the system: Apple Reminders through EventKit,
//! Things through its scripting interface, and a Markdown note for Obsidian.
//!
//! Nothing here decides anything. The frontend compares both sides and asks
//! for single writes (`services/tasks/sync/engine.ts`); these commands read a
//! list, save one item, delete one item.

use serde::{Deserialize, Serialize};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use tauri::AppHandle;

/// Sent when something changed in Reminders, on this Mac or through iCloud.
#[cfg(target_os = "macos")]
const REMINDERS_CHANGED_EVENT: &str = "sndmail-reminders-changed";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Due {
    /// YYYY-MM-DD
    pub date: String,
    /// HH:mm, or none for the whole day.
    pub time: Option<String>,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl Due {
    fn new(year: isize, month: isize, day: isize, time: Option<(isize, isize)>) -> Self {
        Due {
            date: format!("{year:04}-{month:02}-{day:02}"),
            time: time.map(|(hour, minute)| format!("{hour:02}:{minute:02}")),
        }
    }

    /// Year, month and day, then hour and minute.
    #[allow(clippy::type_complexity)]
    fn parts(&self) -> Result<((isize, isize, isize), Option<(isize, isize)>), String> {
        let numbers = |text: &str, separator: char| -> Option<Vec<isize>> {
            text.split(separator).map(|part| part.parse().ok()).collect()
        };
        let bad = || format!("Not a due date: {self:?}");
        let date = match numbers(&self.date, '-').ok_or_else(bad)?[..] {
            [year, month, day] => (year, month, day),
            _ => return Err(bad()),
        };
        let time = match &self.time {
            None => None,
            Some(text) => match numbers(text, ':').ok_or_else(bad)?[..] {
                [hour, minute] => Some((hour, minute)),
                _ => return Err(bad()),
            },
        };
        Ok((date, time))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItem {
    pub id: String,
    pub title: String,
    pub notes: String,
    pub due: Option<Due>,
    pub priority: usize,
    pub completed: bool,
    pub modified_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskList {
    pub container: String,
    /// The list was only just made.
    pub fresh: bool,
    pub items: Vec<TaskItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskValues {
    pub title: String,
    pub notes: String,
    pub due: Option<Due>,
    pub priority: usize,
    pub completed: bool,
}

#[tauri::command]
pub async fn reminders_open(
    app: AppHandle,
    container: Option<String>,
    name: String,
    interactive: bool,
) -> Result<TaskList, String> {
    reminders::open(app, container, name, interactive).await
}

/// Write the `changed` fields of an item, or a new item when there is no id.
#[tauri::command]
pub async fn reminders_save(
    container: String,
    id: Option<String>,
    item: TaskValues,
    changed: Vec<String>,
) -> Result<String, String> {
    reminders::save(&container, id.as_deref(), &item, &changed)
}

#[tauri::command]
pub async fn reminders_delete(id: String) -> Result<(), String> {
    reminders::delete(&id)
}

#[tauri::command]
pub async fn things_open(
    container: Option<String>,
    name: String,
    linked_ids: Vec<String>,
    interactive: bool,
) -> Result<TaskList, String> {
    let answer = things::run(serde_json::json!({
        "op": "open", "container": container, "name": name,
        "linkedIds": linked_ids, "launch": interactive,
    }))
    .await?;
    serde_json::from_value(answer).map_err(|e| format!("Things sent an unexpected answer: {e}"))
}

#[tauri::command]
pub async fn things_save(
    container: String,
    id: Option<String>,
    item: TaskValues,
    changed: Vec<String>,
) -> Result<String, String> {
    let answer = things::run(serde_json::json!({
        "op": "save", "container": container, "id": id, "item": item, "changed": changed,
    }))
    .await?;
    serde_json::from_value(answer).map_err(|e| format!("Things sent an unexpected answer: {e}"))
}

#[tauri::command]
pub async fn things_delete(id: String) -> Result<(), String> {
    things::run(serde_json::json!({ "op": "delete", "id": id })).await.map(|_| ())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskNoteFile {
    path: String,
    content: Option<String>,
    modified_at: Option<i64>,
}

fn read_note(path: &Path) -> Result<Option<String>, String> {
    match std::fs::read_to_string(path) {
        Ok(content) => Ok(Some(content)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Cannot read {}: {e}", path.display())),
    }
}

/// Read the task note in `folder`. A missing note is fine; a missing folder is
/// an error, because a drive that is not mounted must not look like an empty
/// note.
#[tauri::command]
pub async fn task_note_read(folder: String, name: String) -> Result<TaskNoteFile, String> {
    let folder = PathBuf::from(folder);
    if !folder.is_dir() {
        return Err(format!("The folder {} is not there.", folder.display()));
    }
    let path = folder.join(crate::files::sanitize_filename(&name, "tasks.md"));
    let content = read_note(&path)?;
    let modified_at = std::fs::metadata(&path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_secs() as i64);
    Ok(TaskNoteFile { path: path.to_string_lossy().into_owned(), content, modified_at })
}

/// Replace the note, unless it no longer says what was read. Returns whether
/// it was written.
#[tauri::command]
pub async fn task_note_write(
    path: String,
    expected: Option<String>,
    content: String,
) -> Result<bool, String> {
    let path = PathBuf::from(path);
    if path.extension().and_then(|e| e.to_str()) != Some("md") {
        return Err("A task note has to be a Markdown file.".into());
    }
    if read_note(&path)? != expected {
        return Ok(false);
    }
    // Written aside and moved into place, so a crash never leaves half a note.
    // Obsidian ignores files that start with a dot.
    let aside = path.with_file_name(format!(".sndmail-{}.tmp", std::process::id()));
    let written = std::fs::File::create(&aside)
        .and_then(|mut file| file.write_all(content.as_bytes()).and_then(|_| file.sync_all()))
        .and_then(|_| std::fs::rename(&aside, &path));
    if let Err(e) = written {
        let _ = std::fs::remove_file(&aside);
        return Err(format!("Cannot write {}: {e}", path.display()));
    }
    Ok(true)
}

/// Things can only be scripted with an exception Apple rarely grants.
#[cfg(all(target_os = "macos", feature = "app-store"))]
mod things {
    pub async fn run(_request: serde_json::Value) -> Result<serde_json::Value, String> {
        Err("Things is not available in the App Store version.".into())
    }
}

#[cfg(all(target_os = "macos", not(feature = "app-store")))]
mod things {
    /// Runs in `osascript`, which asks the user once whether sndMail may
    /// control Things. The request is its one argument; the answer is JSON.
    const SCRIPT: &str = include_str!("things.js");

    pub async fn run(request: serde_json::Value) -> Result<serde_json::Value, String> {
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(120),
            tokio::process::Command::new("/usr/bin/osascript")
                .args(["-l", "JavaScript", "-e", SCRIPT, "--", &request.to_string()])
                .kill_on_drop(true)
                .output(),
        )
        .await
        .map_err(|_| "Things did not answer.".to_string())?
        .map_err(|e| format!("Could not talk to Things: {e}"))?;
        if !output.status.success() {
            let error = String::from_utf8_lossy(&output.stderr);
            // -1743: the user said no, or has not been asked
            if error.contains("-1743") {
                return Err("sndMail is not allowed to control Things. You can change that in \
                            System Settings, Privacy & Security, Automation."
                    .into());
            }
            return Err(format!("Things: {}", error.trim()));
        }
        let mut answer: serde_json::Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| format!("Things sent an unexpected answer: {e}"))?;
        match answer.get("error").and_then(|e| e.as_str()) {
            Some(error) => Err(error.to_string()),
            None => Ok(answer["ok"].take()),
        }
    }
}

#[cfg(target_os = "macos")]
mod reminders {
    use super::{Due, TaskItem, TaskList, TaskValues, REMINDERS_CHANGED_EVENT};
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObjectProtocol};
    use objc2::sel;
    use objc2_event_kit::{
        EKAlarm, EKAuthorizationStatus, EKCalendar, EKEntityType, EKEventStore,
        EKEventStoreChangedNotification, EKReminder,
    };
    use objc2_foundation::{
        ns_string, NSArray, NSBundle, NSCalendar, NSCalendarIdentifierGregorian, NSCalendarUnit,
        NSDateComponents, NSError, NSNotification, NSNotificationCenter, NSString,
    };
    use std::ptr::NonNull;
    use std::sync::{Mutex, OnceLock};
    use tauri::{AppHandle, Emitter};
    use tokio::sync::oneshot;

    const DENIED: &str = "sndMail is not allowed to use Reminders.";
    /// What `NSDateComponents` answers for a part that was never set.
    const UNSET: isize = isize::MAX;

    struct Held(Retained<EKEventStore>);
    // SAFETY: EKEventStore may be used from any thread; Apple asks for one
    // long-lived store per app, and its fetches answer on their own queue.
    unsafe impl Send for Held {}
    unsafe impl Sync for Held {}
    static STORE: OnceLock<Held> = OnceLock::new();
    static OBSERVED: OnceLock<()> = OnceLock::new();

    fn store() -> &'static EKEventStore {
        &STORE.get_or_init(|| Held(unsafe { EKEventStore::new() })).0
    }

    fn describe(error: &NSError) -> String {
        format!("Reminders: {}", error.localizedDescription())
    }

    fn authorized() -> bool {
        let status =
            unsafe { EKEventStore::authorizationStatusForEntityType(EKEntityType::Reminder) };
        status == EKAuthorizationStatus::FullAccess
    }

    pub async fn open(
        app: AppHandle,
        container: Option<String>,
        name: String,
        interactive: bool,
    ) -> Result<TaskList, String> {
        if !authorized() {
            let undecided = unsafe {
                EKEventStore::authorizationStatusForEntityType(EKEntityType::Reminder)
            } == EKAuthorizationStatus::NotDetermined;
            if !undecided {
                return Err(DENIED.into());
            }
            if !interactive {
                return Err("waiting: Waiting for permission to use Reminders.".into());
            }
            let granted = ask()?.await.map_err(|_| "Reminders never answered.".to_string())??;
            if !granted {
                return Err(DENIED.into());
            }
            // A store made before the permission keeps seeing nothing
            unsafe { store().reset() };
        }
        observe(app);

        let (list, fresh, fetched) = fetch(container.as_deref(), &name)?;
        let items = fetched.await.map_err(|_| "Reminders never answered.".to_string())?;
        Ok(TaskList { container: list, fresh, items })
    }

    /// Show the system's permission prompt.
    #[allow(deprecated)] // the older request is for macOS before 14
    fn ask() -> Result<oneshot::Receiver<Result<bool, String>>, String> {
        // macOS ends a process that asks without saying why, as a bare
        // `tauri dev` binary would
        let explained = NSBundle::mainBundle()
            .objectForInfoDictionaryKey(ns_string!("NSRemindersFullAccessUsageDescription"))
            .is_some();
        if !explained {
            return Err("Reminders only work in the installed app.".into());
        }
        let (tx, rx) = oneshot::channel();
        let tx = Mutex::new(Some(tx));
        let handler = RcBlock::new(move |granted: Bool, error: *mut NSError| {
            // SAFETY: EventKit passes either nil or a valid error
            let outcome = match unsafe { error.as_ref() } {
                Some(error) if !granted.as_bool() => Err(describe(error)),
                _ => Ok(granted.as_bool()),
            };
            if let Some(tx) = tx.lock().ok().and_then(|mut slot| slot.take()) {
                let _ = tx.send(outcome);
            }
        });
        let store = store();
        // SAFETY: the block matches the handler's signature; EventKit copies it
        unsafe {
            // From macOS 14 the old request is refused without asking
            if store.respondsToSelector(sel!(requestFullAccessToRemindersWithCompletion:)) {
                store.requestFullAccessToRemindersWithCompletion(RcBlock::as_ptr(&handler).cast());
            } else {
                store.requestAccessToEntityType_completion(
                    EKEntityType::Reminder,
                    RcBlock::as_ptr(&handler).cast(),
                );
            }
        }
        Ok(rx)
    }

    /// Tell the frontend about changes, from now until the app quits.
    fn observe(app: AppHandle) {
        OBSERVED.get_or_init(|| {
            let handler = RcBlock::new(move |_: NonNull<NSNotification>| {
                let _ = app.emit(REMINDERS_CHANGED_EVENT, ());
            });
            // SAFETY: the block only emits, which any thread may do. The
            // observer is leaked on purpose: it lives as long as the app.
            let observer = unsafe {
                NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                    Some(EKEventStoreChangedNotification),
                    Some(store()),
                    None,
                    &handler,
                )
            };
            std::mem::forget(observer);
        });
    }

    /// The list by its id, else by its name, else a new one.
    fn find_list(container: Option<&str>, name: &str) -> Result<(Retained<EKCalendar>, bool), String> {
        let store = store();
        // SAFETY: plain EventKit calls on a store that has access
        unsafe {
            let lists = store.calendarsForEntityType(EKEntityType::Reminder);
            let named = |wanted: &dyn Fn(&EKCalendar) -> bool| lists.iter().find(|list| wanted(list));
            if let Some(list) = container
                .and_then(|id| named(&|list| list.calendarIdentifier().to_string() == id))
                .or_else(|| {
                    named(&|list| {
                        list.title().to_string() == name && list.allowsContentModifications()
                    })
                })
            {
                return Ok((list, false));
            }
            let source = store
                .defaultCalendarForNewReminders()
                .and_then(|list| list.source())
                .ok_or("Reminders has no account to add a list to.")?;
            let list = EKCalendar::calendarForEntityType_eventStore(EKEntityType::Reminder, store);
            list.setTitle(&NSString::from_str(name));
            list.setSource(Some(&source));
            store.saveCalendar_commit_error(&list, true).map_err(|e| describe(&e))?;
            Ok((list, true))
        }
    }

    type Fetched = (String, bool, oneshot::Receiver<Vec<TaskItem>>);

    fn fetch(container: Option<&str>, name: &str) -> Result<Fetched, String> {
        let (list, fresh) = find_list(container, name)?;
        let (tx, rx) = oneshot::channel();
        let tx = Mutex::new(Some(tx));
        let handler = RcBlock::new(move |found: *mut NSArray<EKReminder>| {
            // SAFETY: EventKit passes either nil or a valid array
            let items = unsafe { found.as_ref() }
                .map(|found| found.iter().map(|reminder| read(&reminder)).collect())
                .unwrap_or_default();
            if let Some(tx) = tx.lock().ok().and_then(|mut slot| slot.take()) {
                let _ = tx.send(items);
            }
        });
        // SAFETY: the list belongs to this store; EventKit copies the block
        unsafe {
            let id = list.calendarIdentifier().to_string();
            let predicate = store()
                .predicateForRemindersInCalendars(Some(&NSArray::from_retained_slice(&[list])));
            store().fetchRemindersMatchingPredicate_completion(&predicate, &handler);
            Ok((id, fresh, rx))
        }
    }

    fn read(reminder: &EKReminder) -> TaskItem {
        // SAFETY: plain getters
        unsafe {
            TaskItem {
                id: reminder.calendarItemIdentifier().to_string(),
                title: reminder.title().to_string(),
                notes: reminder.notes().map(|notes| notes.to_string()).unwrap_or_default(),
                due: reminder.dueDateComponents().and_then(|due| read_due(&due)),
                priority: reminder.priority(),
                completed: reminder.isCompleted(),
                modified_at: reminder
                    .lastModifiedDate()
                    .map(|date| date.timeIntervalSince1970() as i64),
            }
        }
    }

    fn read_due(due: &NSDateComponents) -> Option<Due> {
        let timed = due.hour() != UNSET;
        // A time can be pinned to the zone it was set in; read it in this one
        let local = if timed && due.timeZone().is_some() {
            due.date().map(|date| {
                NSCalendar::currentCalendar().components_fromDate(
                    NSCalendarUnit::Year
                        | NSCalendarUnit::Month
                        | NSCalendarUnit::Day
                        | NSCalendarUnit::Hour
                        | NSCalendarUnit::Minute,
                    &date,
                )
            })
        } else {
            None
        };
        let due = local.as_deref().unwrap_or(due);
        let (year, month, day) = (due.year(), due.month(), due.day());
        if [year, month, day].contains(&UNSET) {
            return None;
        }
        let minute = if due.minute() == UNSET { 0 } else { due.minute() };
        Some(Due::new(year, month, day, timed.then(|| (due.hour(), minute))))
    }

    fn write_due(due: &Due) -> Result<Retained<NSDateComponents>, String> {
        let ((year, month, day), time) = due.parts()?;
        let components = NSDateComponents::new();
        // SAFETY: the identifier is a constant of the framework
        let calendar =
            NSCalendar::calendarWithIdentifier(unsafe { NSCalendarIdentifierGregorian });
        components.setCalendar(calendar.as_deref());
        components.setYear(year);
        components.setMonth(month);
        components.setDay(day);
        if let Some((hour, minute)) = time {
            components.setHour(hour);
            components.setMinute(minute);
        }
        Ok(components)
    }

    fn find(id: &str) -> Option<Retained<EKReminder>> {
        // SAFETY: a plain lookup
        unsafe { store().calendarItemWithIdentifier(&NSString::from_str(id)) }
            .and_then(|item| item.downcast::<EKReminder>().ok())
    }

    pub fn save(
        container: &str,
        id: Option<&str>,
        item: &TaskValues,
        changed: &[String],
    ) -> Result<String, String> {
        if !authorized() {
            return Err(DENIED.into());
        }
        let store = store();
        // SAFETY: plain EventKit calls on objects of this store
        unsafe {
            let reminder = match id {
                Some(id) => find(id).ok_or("Reminders: that reminder is gone.")?,
                None => {
                    let list = store
                        .calendarWithIdentifier(&NSString::from_str(container))
                        .ok_or("Reminders: the list is gone.")?;
                    let reminder = EKReminder::reminderWithEventStore(store);
                    reminder.setCalendar(Some(&list));
                    reminder
                }
            };
            for field in changed {
                match field.as_str() {
                    "title" => reminder.setTitle(Some(&NSString::from_str(&item.title))),
                    "notes" => reminder.setNotes(Some(&NSString::from_str(&item.notes))),
                    "priority" => reminder.setPriority(item.priority),
                    "completed" => reminder.setCompleted(item.completed),
                    "due" => set_due(&reminder, item.due.as_ref())?,
                    other => return Err(format!("Unknown field: {other}")),
                }
            }
            store.saveReminder_commit_error(&reminder, true).map_err(|e| describe(&e))?;
            Ok(reminder.calendarItemIdentifier().to_string())
        }
    }

    /// Set the due date, and the alarm that makes a timed reminder ring. An
    /// alarm for a place, or a while before, is the user's own and stays.
    unsafe fn set_due(reminder: &EKReminder, due: Option<&Due>) -> Result<(), String> {
        let components = due.map(write_due).transpose()?;
        if let Some(alarms) = reminder.alarms() {
            for alarm in alarms.iter() {
                if alarm.absoluteDate().is_some() {
                    reminder.removeAlarm(&alarm);
                }
            }
        }
        reminder.setDueDateComponents(components.as_deref());
        if due.is_some_and(|due| due.time.is_some()) {
            if let Some(date) = components.and_then(|components| components.date()) {
                reminder.addAlarm(&EKAlarm::alarmWithAbsoluteDate(&date));
            }
        }
        Ok(())
    }

    pub fn delete(id: &str) -> Result<(), String> {
        if !authorized() {
            return Err(DENIED.into());
        }
        let Some(reminder) = find(id) else { return Ok(()) };
        // SAFETY: the reminder came from this store
        unsafe { store().removeReminder_commit_error(&reminder, true) }.map_err(|e| describe(&e))
    }
}

#[cfg(not(target_os = "macos"))]
mod things {
    pub async fn run(_request: serde_json::Value) -> Result<serde_json::Value, String> {
        Err("Things is only available on a Mac.".into())
    }
}

#[cfg(not(target_os = "macos"))]
mod reminders {
    use super::{TaskList, TaskValues};
    use tauri::AppHandle;

    const UNAVAILABLE: &str = "Apple Reminders is only available on a Mac.";

    pub async fn open(
        _app: AppHandle,
        _container: Option<String>,
        _name: String,
        _interactive: bool,
    ) -> Result<TaskList, String> {
        Err(UNAVAILABLE.into())
    }

    pub fn save(
        _container: &str,
        _id: Option<&str>,
        _item: &TaskValues,
        _changed: &[String],
    ) -> Result<String, String> {
        Err(UNAVAILABLE.into())
    }

    pub fn delete(_id: &str) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn due_dates_survive_the_round_trip() {
        let timed = Due::new(2026, 3, 5, Some((9, 5)));
        assert_eq!(timed, Due { date: "2026-03-05".into(), time: Some("09:05".into()) });
        assert_eq!(timed.parts(), Ok(((2026, 3, 5), Some((9, 5)))));
        let day = Due::new(2026, 12, 28, None);
        assert_eq!(day.parts(), Ok(((2026, 12, 28), None)));
        assert!(Due { date: "tomorrow".into(), time: None }.parts().is_err());
    }

    #[tokio::test]
    async fn a_note_is_only_replaced_while_it_says_what_was_read() {
        let dir = std::env::temp_dir().join(format!("sndmail-note-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let folder = dir.to_string_lossy().into_owned();

        let note = task_note_read(folder.clone(), "sndMail tasks.md".into()).await.unwrap();
        assert_eq!(note.content, None);
        assert_eq!(task_note_write(note.path.clone(), None, "one".into()).await, Ok(true));
        assert_eq!(
            task_note_write(note.path.clone(), Some("other".into()), "two".into()).await,
            Ok(false)
        );
        let again = task_note_read(folder, "sndMail tasks.md".into()).await.unwrap();
        assert_eq!(again.content.as_deref(), Some("one"));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();

        // A vault on a drive that is not mounted is not an empty vault
        assert!(task_note_read(dir.to_string_lossy().into_owned(), "x.md".into()).await.is_err());
        assert!(task_note_write("/tmp/x.txt".into(), None, String::new()).await.is_err());
    }
}
