#!/usr/bin/env python3
"""Check that new mail arrives by push alone, with nothing polling.

Usage: python3 scripts/test-worker-push-fixture.py [path/to/sndmail-worker]

Runs the real worker against a local Gmail API and IMAP emulator and measures
how long each new message takes to reach the database.
"""

import base64
import http.server
import importlib.util
import json
import os
from pathlib import Path
import socketserver
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
WORKER = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "src-tauri/target/debug/sndmail-worker"
spec = importlib.util.spec_from_file_location("gmail_fixture", ROOT / "scripts/test-worker-fixture.py")
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)


class Mailbox(fixture.Handler):
    """A Gmail API mailbox whose history can lag behind the IMAP doorbell."""
    arrivals = []  # (history id, message id, visible from)
    histories = 0
    user_labels = {"Label_1": "Work", "Label_2": "B\u00fccher/Neu"}
    labelled = {}  # message id -> its labels
    label_changes = []  # (history id, message id)

    @classmethod
    def deliver(cls, message_id, lag=0.0):
        cls.arrivals.append((cls.next_id(), message_id, time.monotonic() + lag))

    @classmethod
    def next_id(cls):
        return 101 + len(cls.arrivals) + len(cls.label_changes)

    @classmethod
    def relabel(cls, message_id, labels):
        """Change labels the way Gmail's own web page does."""
        cls.labelled[message_id] = labels
        cls.label_changes.append((cls.next_id(), message_id))

    def visible(self):
        return [a for a in self.arrivals if a[2] <= time.monotonic()]

    def do_GET(self):
        url = urlparse(self.path)
        if self.headers.get("Authorization") != "Bearer fixture-access-new":
            self.send_error(401)
            return
        latest = str(max([100] + [a[0] for a in self.visible()] + [c[0] for c in self.label_changes]))
        if url.path.endswith("/profile"):
            data = {"historyId": latest}
        elif url.path.endswith("/labels"):
            data = {"labels": [{"id": "INBOX", "name": "INBOX", "type": "system"}] + [
                {"id": id, "name": name, "type": "user"} for id, name in self.user_labels.items()]}
        elif url.path.endswith("/threads"):
            data = {"threads": []}
        elif url.path.endswith("/history"):
            self.__class__.histories += 1
            start = int(parse_qs(url.query)["startHistoryId"][0])
            data = {"historyId": latest, "history": [
                {"messagesAdded": [{"message": {"id": m, "threadId": f"t-{m}", "labelIds": ["INBOX"]}}]}
                for h, m, _ in self.visible() if h > start] + [
                {"id": str(h), "labelsAdded": [{"message": {"id": m, "threadId": f"t-{m}"}}]}
                for h, m in self.label_changes if h > start]}
        else:
            message_id = url.path.rsplit("/t-", 1)[1]
            message = json.loads(json.dumps(fixture.MESSAGE))
            message.update(id=message_id, threadId=f"t-{message_id}", snippet="Hello",
                           labelIds=self.labelled.get(message_id, ["INBOX"]))
            data = {"id": f"t-{message_id}", "messages": [message]}
        payload = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


class Silent(socketserver.StreamRequestHandler):
    """An IMAP server that accepts a connection and never says a word."""
    def handle(self):
        self.rfile.readline()


class Refusing(fixture.GmailImap):
    """An IMAP server that turns the login down."""
    def handle(self):
        self.wfile.write(b"* OK ready\r\n")
        for line in self.rfile:
            self.reply(line.split()[0].decode(), "NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)")


def serve(server_class, handler):
    server = server_class(("127.0.0.1", 0), handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


def until(what, predicate, timeout=25):
    start = time.monotonic()
    while time.monotonic() - start < timeout:
        if predicate():
            return time.monotonic() - start
        time.sleep(0.05)
    raise AssertionError(f"timed out: {what}")


def main():
    http_port = serve(http.server.ThreadingHTTPServer, Mailbox)
    imap_port = serve(socketserver.ThreadingTCPServer, fixture.GmailImap)
    silent_port = serve(socketserver.ThreadingTCPServer, Silent)
    refusing_port = serve(socketserver.ThreadingTCPServer, Refusing)
    with tempfile.TemporaryDirectory(prefix="sndmail-worker-push-") as tmp:
        data = Path(tmp)
        path = data / "sndmail.db"
        data.joinpath("sndmail.key").write_text(base64.b64encode(os.urandom(32)).decode())
        fixture.database(path)

        def query(sql, *args):
            with sqlite3.connect(path) as db:
                return db.execute(sql, args).fetchall()

        with sqlite3.connect(path) as db:
            # Listed first, so a worker that syncs accounts in turn hangs on it
            db.execute("UPDATE accounts SET id='z-gmail'")
            for account, port in (("a-silent", silent_port), ("b-refusing", refusing_port)):
                db.execute("INSERT INTO accounts(id,email,provider,imap_host,imap_port,imap_security,imap_password,auth_method,is_active)"
                           " VALUES(?,?,'imap','127.0.0.1',?,'none','secret','password',1)", (account, f"{account}@example.test", port))
        env = dict(os.environ, SNDMAIL_WORKER_FIXTURE="1", SNDMAIL_WORKER_DATA_DIR=str(data),
                   SNDMAIL_WORKER_GMAIL_URL=f"http://127.0.0.1:{http_port}/gmail/v1/users/me",
                   SNDMAIL_WORKER_TOKEN_URL=f"http://127.0.0.1:{http_port}/token",
                   SNDMAIL_WORKER_GMAIL_IMAP=f"127.0.0.1:{imap_port}")
        process = subprocess.Popen([str(WORKER)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

        def stored(message_id):
            return query("SELECT 1 FROM messages WHERE id=?", message_id)

        def push_state(account):
            rows = query("SELECT state, error FROM worker_push_status WHERE account_id=?", account)
            return rows[0] if rows else (None, None)

        def table_ready():
            return query("SELECT 1 FROM sqlite_master WHERE name='worker_push_status'")

        try:
            until("worker start", table_ready)
            until("live push connection", lambda: push_state("z-gmail")[0] == "connected")
            until("refused login shown", lambda: push_state("b-refusing")[0] == "failed")
            assert push_state("b-refusing")[1] == "provider authentication failed", push_state("b-refusing")
            until("first sync", lambda: query("SELECT history_id FROM accounts WHERE id='z-gmail'")[0][0] == "100")

            Mailbox.deliver("m-ring")
            fixture.GmailImap.ring()
            rang = until("mail announced by the server", lambda: stored("m-ring"))
            assert rang < 3, f"push took {rang:.1f}s"

            time.sleep(1)
            Mailbox.deliver("m-lag", lag=2)
            fixture.GmailImap.ring()
            lagged = until("mail the History API listed late", lambda: stored("m-lag"))

            time.sleep(14)  # let the second looks run out
            quiet = Mailbox.histories
            time.sleep(8)
            assert Mailbox.histories == quiet, "the worker asks for mail without being told"

            # The server hangs up and mail arrives while nobody is listening
            with fixture.GmailImap.lock:
                dropped = list(fixture.GmailImap.idling)
                fixture.GmailImap.idling.clear()
            Mailbox.deliver("m-gap")
            for handler in dropped:
                handler.connection.shutdown(2)
            gap = until("mail that came in during a reconnect", lambda: stored("m-gap"))
            assert gap < 5, f"reconnect took {gap:.1f}s"
            until("push connection reopened", lambda: push_state("z-gmail")[0] == "connected")

            # Labels changed in Gmail itself
            def has_label(message_id, label):
                return query("SELECT 1 FROM thread_labels WHERE thread_id=? AND label_id=?", f"t-{message_id}", label)

            def names():
                return dict(query("SELECT id, name FROM labels WHERE account_id='z-gmail' AND type='user'"))

            folders = ["INBOX", "Work", "[Gmail]/Alle Nachrichten", "B&APw-cher/Neu"]
            until("a connection for each label", lambda: fixture.GmailImap.folders() == sorted(folders))
            time.sleep(16)  # the second looks of the reconnect
            Mailbox.relabel("m-ring", ["INBOX", "Label_1"])
            assert fixture.GmailImap.ring("Work") == 1
            added = until("a label added in Gmail", lambda: has_label("m-ring", "Label_1"))
            Mailbox.relabel("m-ring", ["INBOX"])
            fixture.GmailImap.ring("Work", b"* 1 EXPUNGE\r\n")
            removed = until("a label removed in Gmail", lambda: not has_label("m-ring", "Label_1"))
            assert max(added, removed) < 4, (added, removed)

            Mailbox.relabel("m-ring", ["INBOX", "Label_2"])
            assert fixture.GmailImap.ring("B&APw-cher/Neu") == 1
            until("a second label", lambda: has_label("m-ring", "Label_2"))
            Mailbox.user_labels = {"Label_1": "Job", "Label_3": "New"}
            fixture.GmailImap.ring("[Gmail]/Alle Nachrichten")
            until("labels renamed, made and deleted in Gmail", lambda: names() == {"Label_1": "Job", "Label_3": "New"})
            assert not has_label("m-ring", "Label_2"), "a deleted label stayed on its mail"
            until("connections follow the labels", lambda: fixture.GmailImap.folders() == sorted(
                ["INBOX", "[Gmail]/Alle Nachrichten", "Job", "New"]))
            time.sleep(16)
            quiet = Mailbox.histories
            events = query("SELECT MAX(seq) FROM worker_change_events")
            time.sleep(6)
            assert Mailbox.histories == quiet, "the label connections ask without being told"
            fixture.GmailImap.ring()
            time.sleep(5)
            assert query("SELECT MAX(seq) FROM worker_change_events") == events, "unchanged labels reported as a change"
            print(f"PASS: label added {added:.1f}s, removed {removed:.1f}s; renamed, new and deleted labels follow")
            print(f"PASS: push {rang:.1f}s, late history {lagged:.1f}s, reconnect catch-up {gap:.1f}s, "
                  "no requests while idle, unaffected by a silent and a refusing server")
        except BaseException:
            process.kill()
            print(process.communicate()[1].decode(errors="replace"), file=sys.stderr)
            raise
        finally:
            process.kill()
            process.wait()


if __name__ == "__main__":
    main()
