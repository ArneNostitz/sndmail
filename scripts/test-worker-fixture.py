#!/usr/bin/env python3
"""Run the real sndmail-worker process against a local Gmail fixture.

Usage: python3 scripts/test-worker-fixture.py [path/to/sndmail-worker]
Build the binary first with `cargo build --bin sndmail-worker` in src-tauri.
The fixture never touches the user's mail database or HOME.
"""

import base64
import hashlib
import http.server
import json
import os
from pathlib import Path
import queue
import signal
import socketserver
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
WORKER = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "src-tauri/target/debug/sndmail-worker"
HOLD_SECONDS = int(sys.argv[sys.argv.index("--hold-seconds") + 1]) if "--hold-seconds" in sys.argv else 0
NOW_MS = int(time.time() * 1000)
MESSAGE = {
    "id": "m-fixture-1", "threadId": "t-fixture-1", "labelIds": ["INBOX", "UNREAD"],
    "snippet": "Your verification code is 581942", "internalDate": str(NOW_MS),
    "sizeEstimate": 92,
    "payload": {"mimeType": "text/plain", "headers": [
        {"name": "From", "value": "Fixture <fixture@example.test>"},
        {"name": "To", "value": "reader@example.test"},
        {"name": "Subject", "value": "Your verification code is 581942"},
        {"name": "Message-ID", "value": "<fixture-1@example.test>"},
    ], "body": {"data": base64.urlsafe_b64encode(b"Your verification code is 581942").decode().rstrip("=")}},
}
NEW_MESSAGE = json.loads(json.dumps(MESSAGE))
NEW_MESSAGE["id"] = "m-fixture-2"
NEW_MESSAGE["snippet"] = "Your verification code is 764321"
# An HTML-only mail, whose colours look like codes, with a picture in its body.
NEW_HTML = b'<p style="color:#202124">Your verification code</p><b>764321</b><img src="cid:logo">'
NEW_MESSAGE["payload"] = {
    "mimeType": "multipart/related",
    "headers": [
        *MESSAGE["payload"]["headers"][:2],
        {"name": "Subject", "value": "Finish signing in"},
        {"name": "Message-ID", "value": "<fixture-2@example.test>"},
        {"name": "Authentication-Results", "value": "mx.example.test; spf=pass; dkim=pass; dmarc=pass (p=REJECT)"},
    ],
    "parts": [
        {"mimeType": "text/html", "body": {"data": base64.urlsafe_b64encode(NEW_HTML).decode().rstrip("=")}},
        {"mimeType": "image/png", "filename": "", "headers": [
            {"name": "Content-ID", "value": "<logo>"}, {"name": "Content-Disposition", "value": "inline"},
        ], "body": {"attachmentId": "picture-1", "size": 12}},
    ],
}
TRASH_MESSAGE = json.loads(json.dumps(MESSAGE))
TRASH_MESSAGE.update(id="m-trash", threadId="t-trash", labelIds=["TRASH"], snippet="Old trash", internalDate=str(NOW_MS - 60_000))
TRASH_MESSAGE["payload"]["headers"][2]["value"] = "Old trash"
TRASH_MESSAGE["payload"]["body"]["data"] = base64.urlsafe_b64encode(b"Old trash").decode().rstrip("=")


def mail(id, labels, sender, to):
    return {"id": id, "threadId": "t-" + id, "labelIds": labels, "snippet": id, "internalDate": str(NOW_MS - 120_000),
            "payload": {"mimeType": "text/plain", "headers": [
                {"name": "From", "value": sender}, {"name": "To", "value": to}, {"name": "Subject", "value": id}],
                "body": {"data": "aGk"}}}


# reader@ is the account and reader@alias.test its alias. Every one of these
# carries the user's From or sits in Sent, and only two were sent by the user.
SENT_CASES = {m["id"]: m for m in [
    mail("written", ["SENT"], "reader@alias.test", "customer@x.test"),
    mail("relayed", ["SENT", "INBOX"], "reader@example.test", "reader@alias.test"),
    mail("server", ["INBOX"], "reader@alias.test", "customer@x.test"),
]}
# Stored before verdicts existed and too old for the thread listing, so only
# the message listings can place them: id -> labels Gmail has for it.
OLD_CASES = {"old-written": ["SENT"], "old-relayed": ["SENT", "INBOX"], "old-server": ["INBOX"], "old-draft": ["DRAFT"]}

# One email of this conversation was deleted; the other two stay.
def mixed_message(id_, labels, age):
    message = json.loads(json.dumps(TRASH_MESSAGE))
    message.update(id=id_, threadId="t-mixed", labelIds=labels, snippet=id_, internalDate=str(NOW_MS - age))
    return message


MIXED = [mixed_message("m-kept", ["INBOX"], 90_000), mixed_message("m-reply", ["SENT"], 80_000),
         mixed_message("m-binned", ["TRASH"], 70_000)]


class Handler(http.server.BaseHTTPRequestHandler):
    delta = False
    refreshes = 0
    gets = 0
    full_lists = 0
    full_includes_trash = 0
    rate_limit_next_history = 0
    rate_limit_responses = 0
    long_retry_next_history = 0
    # Set to play a delete that happens while its conversation is being fetched
    deleting_in = None
    touched = False
    thread_gets = []
    def log_message(self, *_args):
        pass

    def do_GET(self):
        self.__class__.gets += 1
        if self.headers.get("Authorization") != "Bearer fixture-access-new":
            self.send_error(401)
            return
        path = urlparse(self.path).path
        if "/threads/" in path:
            self.thread_gets.append(path.rsplit("/", 1)[1])
        if path.endswith("/threads/t-fixture-1") and self.deleting_in:
            with sqlite3.connect(self.deleting_in, timeout=10) as db:
                db.execute("DELETE FROM thread_labels WHERE thread_id='t-fixture-1'")
                db.execute("INSERT INTO thread_labels VALUES ('a-fixture','t-fixture-1','TRASH')")
                db.execute("INSERT INTO pending_operations VALUES ('a-fixture','t-fixture-1','executing',NULL)")
            self.__class__.deleting_in = None
        if path.endswith("/history") and (self.rate_limit_next_history or self.long_retry_next_history):
            long_retry = bool(self.long_retry_next_history)
            if long_retry:
                self.__class__.long_retry_next_history -= 1
                self.send_response(429)
                self.send_header("Retry-After", "120")
            else:
                self.__class__.rate_limit_next_history -= 1
                self.send_response(403)
            self.__class__.rate_limit_responses += 1
            body = json.dumps({"error": {"errors": [{"reason": "rateLimitExceeded"}]}}).encode()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path.endswith("/profile"):
            data = {"historyId": "100"}
        elif path.endswith("/labels"):
            data = {"labels": [{"id": "INBOX", "name": "Inbox", "type": "system"}]}
        elif path.endswith("/threads"):
            self.__class__.full_lists += 1
            include_trash = "includeSpamTrash=true" in self.path
            self.__class__.full_includes_trash += int(include_trash)
            data = {"threads": [{"id": "t-fixture-1"}] + ([{"id": "t-trash"}, {"id": "t-mixed"}] if include_trash else [])
                    + [{"id": m["threadId"]} for m in SENT_CASES.values()]}
        elif path.removeprefix("/gmail/v1/users/me/threads/t-") in SENT_CASES:
            case = SENT_CASES[path.removeprefix("/gmail/v1/users/me/threads/t-")]
            data = {"id": case["threadId"], "messages": [case]}
        elif path.endswith("/messages"):
            wanted = set(parse_qs(urlparse(self.path).query)["labelIds"])
            labelled = {**{m["id"]: m["labelIds"] for m in SENT_CASES.values()}, **OLD_CASES}
            data = {"messages": [{"id": id} for id, labels in labelled.items() if wanted <= set(labels)]}
        elif path.endswith("/threads/t-fixture-1"):
            data = {"id": "t-fixture-1", "messages": [MESSAGE, NEW_MESSAGE] if self.delta else [MESSAGE]}
        elif path.endswith("/threads/t-trash"):
            data = {"id": "t-trash", "messages": [TRASH_MESSAGE]}
        elif path.endswith("/threads/t-mixed"):
            data = {"id": "t-mixed", "messages": MIXED}
        elif path.endswith("/history"):
            if "startHistoryId=101" in self.path and self.touched:
                data = {"historyId": "102", "history": [{"id": "102", "labelsAdded": [
                    {"message": {"id": "m", "threadId": id}} for id in ("t-fixture-1", "t-trash")]}]}
            elif self.delta and "startHistoryId=100" in self.path:
                data = {"historyId": "101", "history": [{"messagesAdded": [{"message": {
                    "id": "m-fixture-2", "threadId": "t-fixture-1", "labelIds": ["INBOX", "UNREAD"]}}]}]}
            else:
                data = {"historyId": "101" if self.delta else "100", "history": []}
        else:
            self.send_error(404)
            return
        payload = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        if urlparse(self.path).path != "/token":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", "0"))
        form = parse_qs(self.rfile.read(length).decode())
        expected = "fixture-refresh" if self.__class__.refreshes == 0 else "fixture-refresh-new"
        if form.get("refresh_token") != [expected]:
            self.send_error(401)
            return
        self.__class__.refreshes += 1
        payload = json.dumps({"access_token": "fixture-access-new", "refresh_token": "fixture-refresh-new", "expires_in": 3600}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def database(path):
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE _migrations(version INTEGER PRIMARY KEY);
        INSERT INTO _migrations VALUES (36);
        CREATE TABLE accounts (
            id TEXT PRIMARY KEY, email TEXT, display_name TEXT, created_at INTEGER DEFAULT 0,
            provider TEXT, access_token TEXT, refresh_token TEXT,
            token_expires_at INTEGER, history_id TEXT, imap_host TEXT, imap_port INTEGER,
            imap_security TEXT, imap_username TEXT, imap_password TEXT, auth_method TEXT,
            oauth_provider TEXT, oauth_client_id TEXT, oauth_client_secret TEXT,
            accept_invalid_certs INTEGER, is_active INTEGER, last_sync_at INTEGER, updated_at INTEGER
        );
        CREATE TABLE send_as_aliases(account_id TEXT, email TEXT);
        CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE labels(id TEXT, account_id TEXT, name TEXT, type TEXT, color_bg TEXT,
            color_fg TEXT, imap_folder_path TEXT, imap_special_use TEXT,
            PRIMARY KEY(account_id,id));
        CREATE TABLE threads(id TEXT, account_id TEXT, subject TEXT, snippet TEXT,
            last_message_at INTEGER, message_count INTEGER, is_read INTEGER, is_starred INTEGER,
            is_important INTEGER, has_attachments INTEGER, is_muted INTEGER DEFAULT 0,
            is_snoozed INTEGER DEFAULT 0, snooze_until INTEGER,
            PRIMARY KEY(account_id,id));
        CREATE TABLE thread_labels(account_id TEXT, thread_id TEXT, label_id TEXT,
            PRIMARY KEY(account_id,thread_id,label_id));
        CREATE TABLE messages(id TEXT, account_id TEXT, thread_id TEXT, from_address TEXT,
            from_name TEXT, to_addresses TEXT, cc_addresses TEXT, bcc_addresses TEXT, reply_to TEXT,
            subject TEXT, snippet TEXT, date INTEGER, is_read INTEGER, is_starred INTEGER,
            body_html TEXT, body_text TEXT, body_cached INTEGER, raw_size INTEGER, internal_date INTEGER,
            list_unsubscribe TEXT, list_unsubscribe_post TEXT, message_id_header TEXT,
            references_header TEXT, in_reply_to_header TEXT, disposition_notification_to TEXT,
            auth_results TEXT, is_read_receipt INTEGER DEFAULT 0, in_sent INTEGER, sent_by_me INTEGER,
            PRIMARY KEY(account_id,id));
        CREATE TABLE trashed_messages(account_id TEXT, message_id TEXT, PRIMARY KEY(account_id,message_id),
            FOREIGN KEY(account_id,message_id) REFERENCES messages(account_id,id) ON DELETE CASCADE) WITHOUT ROWID;
        CREATE VIRTUAL TABLE messages_fts USING fts5(subject,from_name,from_address,body_text,snippet,
            content='messages',content_rowid='rowid',tokenize='trigram');
        CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
            INSERT INTO messages_fts(rowid,subject,from_name,from_address,body_text,snippet)
            VALUES(new.rowid,new.subject,new.from_name,new.from_address,new.body_text,new.snippet);
        END;
        CREATE TABLE attachments(id TEXT PRIMARY KEY, message_id TEXT, account_id TEXT,
            filename TEXT, mime_type TEXT, size INTEGER, gmail_attachment_id TEXT,
            imap_part_id TEXT, content_id TEXT, is_inline INTEGER);
        CREATE TABLE pending_operations(account_id TEXT, resource_id TEXT, status TEXT, next_retry_at INTEGER);
        CREATE TABLE folder_sync_state(account_id TEXT, folder_path TEXT, uidvalidity INTEGER,
            last_uid INTEGER, modseq INTEGER, last_sync_at INTEGER, PRIMARY KEY(account_id,folder_path));
    """)
    db.execute("INSERT INTO accounts(id,email,provider,access_token,refresh_token,token_expires_at,is_active) VALUES(?,?,?,?,?,?,1)",
               ("a-fixture", "reader@example.test", "gmail_api", "expired-token", "fixture-refresh", int(time.time()) - 1))
    db.execute("INSERT INTO settings VALUES ('google_client_id','fixture-client')")
    db.execute("INSERT INTO threads(id,account_id,subject,last_message_at,message_count,is_read,is_starred) VALUES('t-trash','a-fixture','Old trash',?,1,1,0)", (NOW_MS - 60_000,))
    db.execute("INSERT INTO messages(id,account_id,thread_id,subject,body_text,date,is_read,is_starred) VALUES('m-trash','a-fixture','t-trash','Old trash','Old trash',?,1,0)", (NOW_MS - 60_000,))
    db.execute("INSERT INTO thread_labels VALUES ('a-fixture','t-trash','TRASH')")
    db.execute("INSERT INTO send_as_aliases VALUES('a-fixture','Reader@alias.test')")
    db.commit()
    db.close()


def add_old_mail(path):
    """Mail from before verdicts, with SENT on every thread as it was then."""
    with sqlite3.connect(path) as db:
        for id in OLD_CASES:
            to = "reader@example.test" if id == "old-relayed" else "customer@x.test"
            db.execute("INSERT INTO threads(id,account_id,last_message_at) VALUES(?,'a-fixture',1)", ("t-" + id,))
            db.execute("INSERT INTO messages(id,account_id,thread_id,from_address,to_addresses,date) VALUES(?,'a-fixture',?,'reader@alias.test',?,1)", (id, "t-" + id, to))
            db.execute("INSERT INTO thread_labels VALUES('a-fixture',?,'SENT')", ("t-" + id,))


def assert_sent_verdicts(path):
    def verdicts():
        with sqlite3.connect(path) as db:
            rows = dict(db.execute("SELECT id, sent_by_me FROM messages"))
            labelled = {row[0] for row in db.execute("SELECT thread_id FROM thread_labels WHERE label_id='SENT'")}
        return {id: rows.get(id, "missing") for id in [*SENT_CASES, *OLD_CASES]}, labelled
    expected = {"written": 1, "relayed": 0, "server": 0,
                "old-written": 1, "old-relayed": 0, "old-server": 0, "old-draft": None}
    stop = time.monotonic() + 20
    while verdicts() != (expected, {"t-written", "t-old-written"}):
        assert time.monotonic() < stop, f"wrong sent verdicts: {verdicts()}"
        time.sleep(0.1)


def await_mail(path, deadline=20):
    stop = time.monotonic() + deadline
    while time.monotonic() < stop:
        with sqlite3.connect(path) as db:
            result = db.execute("SELECT id, thread_id, body_text FROM messages WHERE id='m-fixture-1'").fetchone()
            # The first sync stores several conversations; wait for the last
            if result and db.execute("SELECT 1 FROM worker_mail_status WHERE phase='ready'").fetchone():
                return result
        time.sleep(0.1)
    raise AssertionError("worker did not persist fixture message")


class GmailImap(socketserver.StreamRequestHandler):
    """Stands in for imap.gmail.com: XOAUTH2, LIST, SELECT, IDLE. The worker
    uses it only as a doorbell, so nothing here serves mail."""
    logins = []
    idling = []
    lock = threading.Lock()

    def handle(self):
        self.wfile.write(b"* OK fixture Gimap ready\r\n")
        self.wfile.flush()
        idle_tag = None
        while True:
            line = self.rfile.readline()
            if not line:
                with GmailImap.lock:
                    if self in GmailImap.idling:
                        GmailImap.idling.remove(self)
                return
            line = line.decode(errors="replace").strip()
            if idle_tag and line.upper() == "DONE":
                self.reply(idle_tag, "OK IDLE terminated")
                with GmailImap.lock:
                    if self in GmailImap.idling:
                        GmailImap.idling.remove(self)
                idle_tag = None
                continue
            parts = line.split(" ", 3)
            if len(parts) < 2:
                continue
            tag, command = parts[0], parts[1].upper()
            if command == "CAPABILITY":
                self.wfile.write(b"* CAPABILITY IMAP4rev1 IDLE AUTH=XOAUTH2 SASL-IR\r\n")
            elif command == "AUTHENTICATE" and len(parts) >= 3 and parts[2].upper() == "XOAUTH2":
                if len(parts) == 4:
                    initial = parts[3]
                else:
                    # async-imap waits for a continuation before sending it.
                    self.wfile.write(b"+ \r\n")
                    self.wfile.flush()
                    initial = self.rfile.readline().decode().strip()
                fields = dict(
                    item.split("=", 1) for item in base64.b64decode(initial).decode().split("\x01") if "=" in item
                )
                with GmailImap.lock:
                    GmailImap.logins.append((fields.get("user"), fields.get("auth")))
            elif command in ("SELECT", "EXAMINE"):
                self.folder = line.split(" ", 2)[2].strip('"')
                self.wfile.write(b"* 1 EXISTS\r\n* OK [UIDVALIDITY 1] valid\r\n")
            elif command == "LIST":
                self.wfile.write(b'* LIST (\\HasNoChildren) "/" "INBOX"\r\n'
                                 b'* LIST (\\All \\HasNoChildren) "/" "[Gmail]/Alle Nachrichten"\r\n')
            elif command == "IDLE":
                self.wfile.write(b"+ idling\r\n")
                self.wfile.flush()
                idle_tag = tag
                with GmailImap.lock:
                    GmailImap.idling.append(self)
                continue
            elif command == "LOGOUT":
                self.wfile.write(b"* BYE\r\n")
                self.reply(tag, "OK LOGOUT")
                return
            elif command != "NOOP":
                self.reply(tag, "BAD unsupported")
                continue
            self.reply(tag, "OK completed")

    def reply(self, tag, text):
        self.wfile.write(f"{tag} {text}\r\n".encode())
        self.wfile.flush()

    @classmethod
    def folders(cls):
        with cls.lock:
            return sorted(handler.folder for handler in cls.idling)

    @classmethod
    def ring(cls, folder="INBOX", line=b"* 2 EXISTS\r\n"):
        with cls.lock:
            listening = [handler for handler in cls.idling if handler.folder == folder]
            for handler in listening:
                handler.wfile.write(line)
                handler.wfile.flush()
            return len(listening)


def wake(data):
    return request(data, {"op": "wake"})


def request(data, payload):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.connect(str(data / "worker.sock"))
        client.sendall(json.dumps(payload).encode() + b"\n")
        response = b""
        while b"\n" not in response:
            chunk = client.recv(4096)
            if not chunk:
                raise ConnectionError("worker closed control socket before response")
            response += chunk
        return json.loads(response.split(b"\n", 1)[0])


def assert_delete_survives_sync(data):
    """A delete made while its conversation is being fetched must not be undone
    by what was fetched, and waiting for it must not fetch the rest again."""
    path = data / "sndmail.db"

    def wait(sql, what):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            with sqlite3.connect(path) as db:
                if db.execute(sql).fetchone()[0]:
                    return
            time.sleep(0.05)
        raise AssertionError(what)

    Handler.thread_gets.clear()
    Handler.deleting_in = path
    Handler.touched = True
    wake(data)
    deadline = time.monotonic() + 10
    while set(Handler.thread_gets) != {"t-fixture-1", "t-trash"} and time.monotonic() < deadline:
        time.sleep(0.05)
    # Two further tries while the server has not answered
    for _ in range(2):
        time.sleep(0.7)
        wake(data)
    time.sleep(0.7)
    assert sorted(Handler.thread_gets) == ["t-fixture-1", "t-trash"], Handler.thread_gets
    with sqlite3.connect(path) as db:
        labels = db.execute("SELECT label_id FROM thread_labels WHERE thread_id='t-fixture-1'").fetchall()
        assert labels == [("TRASH",)], f"sync undid a delete: {labels}"
        assert db.execute("SELECT history_id FROM accounts").fetchone()[0] == "101"
        db.execute("UPDATE pending_operations SET status='done', next_retry_at=?", (int(time.time() * 1000),))
    time.sleep(0.1)
    wake(data)
    wait("SELECT history_id = '102' FROM accounts", "sync did not go on after the delete")
    assert sorted(Handler.thread_gets) == ["t-fixture-1", "t-fixture-1", "t-trash"], Handler.thread_gets
    with sqlite3.connect(path) as db:
        db.execute("DELETE FROM pending_operations")
    Handler.touched = False


def main():
    if not WORKER.is_file():
        raise SystemExit(f"Build worker first: {WORKER}")
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    gimap = socketserver.ThreadingTCPServer(("127.0.0.1", 0), GmailImap)
    gimap.daemon_threads = True
    threading.Thread(target=gimap.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory(prefix="sndmail-worker-fixture-") as tmp:
        data = Path(tmp)
        data.joinpath("sndmail.key").write_text(base64.b64encode(os.urandom(32)).decode())
        database(data / "sndmail.db")
        add_old_mail(data / "sndmail.db")
        profile_token = "fixture-profile-token"
        profiles = [{"profile_id": "fixture", "token_sha256": hashlib.sha256(profile_token.encode()).hexdigest(),
                     "account_ids": ["a-fixture"], "scopes": ["metadata"]}]
        profile_path = data / "worker-profiles.json"
        profile_path.write_text(json.dumps(profiles))
        profile_path.chmod(0o600)
        env = dict(os.environ, SNDMAIL_WORKER_FIXTURE="1", SNDMAIL_WORKER_DATA_DIR=str(data),
                   SNDMAIL_WORKER_GMAIL_URL=f"http://127.0.0.1:{server.server_port}/gmail/v1/users/me",
                   SNDMAIL_WORKER_TOKEN_URL=f"http://127.0.0.1:{server.server_port}/token",
                   SNDMAIL_WORKER_GMAIL_IMAP=f"127.0.0.1:{gimap.server_address[1]}")
        process = subprocess.Popen([str(WORKER)], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            deadline = time.monotonic() + 10
            while not (data / "worker.sock").exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            assert request(data, {"op": "health"})["data"]["protocol"] == 1
            result = await_mail(data / "sndmail.db")
            with sqlite3.connect(data / "sndmail.db") as db:
                assert result == ("m-fixture-1", "t-fixture-1", "Your verification code is 581942")
                assert db.execute("SELECT COUNT(*) FROM messages_fts WHERE messages_fts MATCH 'verification'").fetchone()[0] == 1
                assert db.execute("SELECT history_id FROM accounts WHERE id='a-fixture'").fetchone()[0] == "100"
                refreshed = db.execute("SELECT access_token FROM accounts WHERE id='a-fixture'").fetchone()[0]
                assert refreshed != "fixture-access-new" and ":" in refreshed
                refresh_credential = db.execute("SELECT refresh_token FROM accounts WHERE id='a-fixture'").fetchone()[0]
                assert refresh_credential != "fixture-refresh-new" and ":" in refresh_credential
                initial_refreshes = Handler.refreshes
                assert initial_refreshes == 1, "concurrent startup paths refreshed one credential twice"
                assert db.execute("SELECT COUNT(*) FROM worker_change_events").fetchone()[0] == 1
                assert db.execute("SELECT COUNT(*) FROM worker_otp_notifications").fetchone()[0] == 0
                assert db.execute("SELECT COUNT(*) FROM messages WHERE id='m-trash'").fetchone()[0] == 1
                assert db.execute("SELECT message_id FROM trashed_messages").fetchall() == [("m-binned",)]
                assert db.execute("SELECT message_count, snippet FROM threads WHERE id='t-mixed'").fetchone() == (2, "m-reply")
                assert db.execute("SELECT COUNT(*) FROM thread_labels WHERE thread_id='t-mixed' AND label_id='TRASH'").fetchone()[0] == 0
                assert Handler.full_includes_trash == Handler.full_lists
                assert db.execute("SELECT phase FROM worker_mail_status WHERE id=1").fetchone()[0] == "ready"
            assert_sent_verdicts(data / "sndmail.db")
            auth = {"profile_id": "fixture", "token": profile_token}
            accounts = request(data, {"op": "list_accounts", **auth})
            assert accounts["ok"] and accounts["data"]["accounts"][0]["id"] == "a-fixture"
            recent = request(data, {"op": "recent_messages", "account_id": "a-fixture", **auth})
            assert recent["ok"] and recent["data"]["messages"][0]["id"] == "m-fixture-1"
            changes = request(data, {"op": "changes", **auth})
            assert changes["ok"] and len(changes["data"]["events"]) == 1
            cursor = changes["data"]["next_cursor"]
            Handler.delta = True
            Handler.rate_limit_next_history = 1
            # The Gmail account's IDLE doorbell: XOAUTH2 with the refreshed
            # token, then an EXISTS push must run the History delta.
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                with GmailImap.lock:
                    logged_in = ("reader@example.test", "Bearer fixture-access-new") in GmailImap.logins
                    idling = len(GmailImap.idling) > 0
                if logged_in and idling:
                    break
                time.sleep(0.1)
            else:
                raise AssertionError(f"Gmail account did not IDLE with its fresh token: {GmailImap.logins}")
            assert Handler.refreshes == initial_refreshes, "IDLE connect refreshed a still-valid token"
            assert GmailImap.ring() == 1
            deadline = time.monotonic() + (45 if HOLD_SECONDS else 20)
            while time.monotonic() < deadline:
                with sqlite3.connect(data / "sndmail.db") as db:
                    persisted = db.execute("SELECT COUNT(*) FROM messages WHERE id='m-fixture-2'").fetchone()[0] == 1
                    otp = db.execute("SELECT COUNT(*) FROM worker_otp_notifications").fetchone()[0] == 1
                    history = db.execute("SELECT history_id FROM accounts WHERE id='a-fixture'").fetchone()[0] == "101"
                    if persisted and otp and history:
                        break
                time.sleep(0.1)
            else:
                raise AssertionError("Gmail IDLE push did not trigger History delta")
            with sqlite3.connect(data / "sndmail.db") as db:
                auth_results = db.execute("SELECT auth_results FROM messages WHERE id='m-fixture-2'").fetchone()[0]
                assert json.loads(auth_results)["aggregate"] == "pass"
                assert db.execute("SELECT content_id, is_inline FROM attachments WHERE message_id='m-fixture-2'").fetchall() == [("logo", 1)]
                assert db.execute("SELECT COUNT(*) FROM worker_mail_notifications").fetchone()[0] == 0, "a code mail was also announced as new mail"
            assert Handler.rate_limit_responses == 1, "transient Gmail 403 was not retried"
            if HOLD_SECONDS:
                with sqlite3.connect(data / "sndmail.db") as db:
                    delivered = db.execute("SELECT delivered FROM worker_otp_notifications WHERE message_id='m-fixture-2'").fetchone()[0]
                print(f"Packaged notification fixture: worker PID={process.pid}, data={data}, OTP OS request accepted={delivered}", flush=True)
                time.sleep(HOLD_SECONDS)
            wake(data)
            time.sleep(0.5)
            with sqlite3.connect(data / "sndmail.db") as db:
                assert db.execute("SELECT COUNT(*) FROM worker_otp_notifications").fetchone()[0] == 1
                assert db.execute("SELECT COUNT(*) FROM messages WHERE id='m-trash'").fetchone()[0] == 1
            replay = request(data, {"op": "changes", "cursor": {"seq": cursor}, **auth})
            assert replay["ok"] and len(replay["data"]["events"]) == 1
            assert_delete_survives_sync(data)
            with sqlite3.connect(data / "sndmail.db") as db:
                db.execute("INSERT INTO worker_resync_requests(account_id) VALUES ('a-fixture')")
            lists_before = Handler.full_lists
            wake(data)
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                with sqlite3.connect(data / "sndmail.db") as db:
                    pending_resync = db.execute("SELECT COUNT(*) FROM worker_resync_requests").fetchone()[0]
                if Handler.full_lists > lists_before and pending_resync == 0:
                    break
                time.sleep(0.1)
            else:
                raise AssertionError("queued full resync did not complete")
            with sqlite3.connect(data / "sndmail.db") as db:
                assert db.execute("SELECT COUNT(*) FROM worker_otp_notifications").fetchone()[0] == 1
            duplicate = subprocess.Popen([str(WORKER)], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            duplicate_out, duplicate_err = duplicate.communicate(timeout=15)
            assert duplicate.returncode != 0 and b"already owns" in duplicate_err, (duplicate_out, duplicate_err)
            try:
                sample = subprocess.run(["ps", "-o", "rss=,%cpu=", "-p", str(process.pid)], capture_output=True, text=True)
                print(f"Fixture worker snapshot RSS KiB and CPU%: {sample.stdout.strip()}")
            except PermissionError:
                print("Fixture worker snapshot RSS/CPU sampling unavailable in this sandbox")
            previous_gets = Handler.gets
            process.kill()
            process.communicate(timeout=5)
            process = subprocess.Popen([str(WORKER)], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                try:
                    if request(data, {"op": "health"})["data"]["state"] == "ready":
                        break
                except (OSError, KeyError):
                    pass
                time.sleep(0.1)
            else:
                raise AssertionError("worker did not recover after SIGKILL")
            wake(data)
            deadline = time.monotonic() + 10
            while Handler.gets <= previous_gets and time.monotonic() < deadline:
                time.sleep(0.1)
            assert Handler.gets > previous_gets, "restarted worker did not contact fixture provider"
            with sqlite3.connect(data / "sndmail.db") as db:
                assert db.execute("SELECT COUNT(*) FROM worker_otp_notifications").fetchone()[0] == 1
                assert Handler.refreshes == initial_refreshes, "restarted worker did not decrypt persisted access token"
            Handler.long_retry_next_history = 1
            before_retry = Handler.rate_limit_responses
            wake(data)
            deadline = time.monotonic() + 10
            while Handler.rate_limit_responses == before_retry and time.monotonic() < deadline:
                time.sleep(0.05)
            assert Handler.rate_limit_responses > before_retry, "Retry-After fixture was not reached"
            started = time.monotonic()
            process.send_signal(signal.SIGTERM)
            process.communicate(timeout=3)
            assert time.monotonic() - started < 3, "worker did not cancel a bounded retry wait"
            print("PASS: separate worker encrypted OAuth refresh, Gmail IDLE doorbell (XOAUTH2, fresh token) → history delta, transient Gmail 403 recovery, bounded retry cancellation, baseline, history delta, force resync, API profile/replay, lock, SIGKILL recovery, OTP dedup")
        finally:
            process.send_signal(signal.SIGTERM)
            try:
                process.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.communicate()
    server.shutdown()


if __name__ == "__main__":
    main()
