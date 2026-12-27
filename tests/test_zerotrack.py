import json
import sqlite3
import socket
import queue
from contextlib import contextmanager
import tempfile
import threading
import unittest
from datetime import datetime, timedelta
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree

import zerotrack


class PureTests(unittest.TestCase):
    def test_bot_probability_typical_samples(self):
        detector = zerotrack.BotDetector()
        self.assertGreater(detector.predict_bot_probability(45, 0), .8)
        self.assertLess(detector.predict_bot_probability(1200, 12), .2)
        self.assertTrue(0 <= detector.predict_bot_probability(10**9, 10**9) <= 1)
        self.assertTrue(0 <= detector.predict_bot_probability(None, 0) <= 1)

    def test_svg_for_empty_and_zero_series(self):
        self.assertEqual(zerotrack.generate_dark_svg_chart({}), '')
        html = zerotrack.generate_dark_svg_chart({'2026-01-01': 0, '2026-01-02': 0})
        svg = ElementTree.fromstring(html[html.index('<svg'):html.index('</svg>')+6])
        self.assertEqual(svg.tag, 'svg')
        self.assertEqual(len(svg.findall('polyline')), 1)


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'test.db'
        self.db_patch = patch.object(zerotrack, 'DB_FILE', str(self.db))
        self.db_patch.start()
        self.seed_patch = patch.object(zerotrack, 'auto_seed_traffic')
        self.seed_patch.start()
        zerotrack.init_db()
        self.server = zerotrack.BoundedHTTPServer(('127.0.0.1', 0), zerotrack.ZeroTrackHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.cookie = None
        self.last_headers = {}
        self.origin = 'https://example.test'
        self.signup('owner@example.test')

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.seed_patch.stop()
        self.db_patch.stop()
        self.tmp.cleanup()

    def request(self, method, path, body=None, *, cookie=True, origin=None, headers=None):
        with_connection = HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
        request_headers = {'Content-Type': 'application/json'}
        if cookie and self.cookie:
            request_headers['Cookie'] = self.cookie
        if path == '/api/track':
            request_headers['Origin'] = self.origin if origin is None else origin
        elif origin is not None:
            request_headers['Origin'] = origin
        if headers:
            request_headers.update(headers)
        try:
            with_connection.request(method, path, body=body, headers=request_headers)
            response = with_connection.getresponse()
            self.last_headers = dict(response.getheaders())
            return response.status, response.read().decode()
        finally:
            with_connection.close()

    def signup(self, email):
        status, _ = self.request('POST', '/api/signup', json.dumps({'email': email, 'password': 'fictional-password'}))
        self.assertEqual(status, 200)
        self.cookie = self.last_headers['Set-Cookie'].split(';', 1)[0]
        return self.cookie

    def register(self, domain='example.test', demo=False):
        status, body = self.request('POST', '/api/register', json.dumps({'origin': 'https://' + domain, 'demo': demo}))
        self.assertEqual(status, 200)
        return json.loads(body)['site_id']

    def test_home_and_tracker(self):
        self.assertIn('ZeroTrack', self.request('GET', '/')[1])
        self.assertEqual(self.request('GET', '/track.js')[0], 200)
        self.assertEqual(self.request('GET', '/missing')[0], 404)

    def test_registration_ids_unique(self):
        with patch('zerotrack.time.time', return_value=123456789):
            self.assertNotEqual(self.register(), self.register())

    def test_tracking_dashboard_escaping_and_site_isolation(self):
        site = self.register()
        with sqlite3.connect(self.db) as conn:
            conn.execute('UPDATE sites SET domain=? WHERE id=?', ('Example & Co.', site))
        other = self.register('other.test')
        self.assertEqual(self.request('POST', '/api/track', json.dumps({'site_id': site, 'path': '/a<b>', 'load_time': 1200, 'interactions': 12}))[0], 200)
        status, html = self.request('GET', '/dashboard?site=' + site)
        self.assertEqual(status, 200)
        self.assertIn('Example &amp; Co.', html)
        self.assertIn('/a&lt;b&gt;', html)
        self.assertNotIn('/a<b>', html)
        self.assertNotIn('/a&lt;b&gt;', self.request('GET', '/dashboard?site=' + other)[1])
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(conn.execute('SELECT COUNT(*) FROM pageviews').fetchone()[0], 1)

    def test_dashboard_calendar_window_matches_cards_chart_and_feed(self):
        site = self.register()
        other = self.register('other.test')
        now = datetime(2026, 3, 10, 12, 0)
        midnight = now.replace(hour=0)

        class FrozenDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return now if tz is None else now.astimezone(tz)

        for days in (7, 30):
            with self.subTest(days=days):
                cutoff = midnight - timedelta(days=days - 1)
                rows = [
                    (cutoff - timedelta(seconds=1), site, '/before-window', 0, .1, 'old'),
                    (cutoff, site, '/window-start', 0, .1, 'human-start'),
                    (now - timedelta(seconds=10), site, '/within-window', 0, .1, 'human-now'),
                    (now, site, '/bot-within', 0, .95, 'bot-now'),
                    (now + timedelta(seconds=1), site, '/future', 0, .1, 'future'),
                    (now, other, '/other-site', 0, .1, 'other'),
                ]
                with sqlite3.connect(self.db) as conn:
                    conn.execute('DELETE FROM pageviews')
                    conn.executemany(
                        'INSERT INTO pageviews (timestamp, site_id, path, load_time, bot_prob, session_hash) VALUES (?, ?, ?, ?, ?, ?)',
                        [(int(ts.timestamp()), sid, path, load, bot, session)
                         for ts, sid, path, load, bot, session in rows],
                    )
                with patch('zerotrack.time.time', return_value=now.timestamp()), patch('zerotrack.datetime', FrozenDatetime), patch(
                    'zerotrack.generate_dark_svg_chart', wraps=zerotrack.generate_dark_svg_chart
                ) as chart:
                    status, html = self.request('GET', f'/dashboard?site={site}&days={days}')
                self.assertEqual(status, 200)
                data = chart.call_args.args[0]
                self.assertEqual(len(data), days)
                self.assertEqual(list(data)[0], cutoff.date().isoformat())
                self.assertEqual(list(data)[-1], now.date().isoformat())
                self.assertIn('Daily visitor IDs</div><div class="metric-val">2', html)
                self.assertEqual(sum(data.values()), 2)
                self.assertIn('Likely bots (heuristic)</div><div class="metric-val" style="color:#ef4444;">1', html)
                self.assertIn('Avg. Load Time</div><div class="metric-val">0 ms', html)
                self.assertIn('2 / 500 Visitor IDs', html)
                self.assertIn('/window-start', html)
                self.assertIn('/bot-within', html)
                self.assertNotIn('/before-window', html)
                self.assertNotIn('/future', html)
                self.assertNotIn('/other-site', html)

    def test_dashboard_empty_average_remains_unavailable(self):
        site = self.register()
        status, html = self.request('GET', f'/dashboard?site={site}&days=7')
        self.assertEqual(status, 200)
        self.assertIn('Avg. Load Time</div><div class="metric-val">N/A', html)

    def test_invalid_requests_rejected(self):
        self.assertEqual(self.request('POST', '/api/register', 'not json')[0], 400)
        self.assertEqual(self.request('POST', '/api/register', '[]')[0], 400)
        self.assertEqual(self.request('POST', '/api/register', 'x'*65537)[0], 413)
        site = self.register()
        self.assertEqual(self.request('POST', '/api/track', json.dumps({'site_id': site, 'load_time': 'invalid'}))[0], 400)
        self.assertEqual(self.request('POST', '/api/track', json.dumps({'site_id': 'nonexistent'}))[0], 404)
        self.assertEqual(self.request('GET', '/dashboard?site='+site+'&days=no')[0], 400)
        self.assertEqual(self.request('GET', '/dashboard?site='+site+'&days=99999')[0], 400)
        self.assertEqual(self.request('GET', '/dashboard?site=nonexistent')[0], 404)
        self.assertEqual(self.request('POST', '/nonexistent', '{}')[0], 404)

    def test_authentication_account_isolation_and_persistent_ids(self):
        cookie_a = self.cookie
        site_a = self.register()
        self.assertEqual(self.request('GET', '/dashboard?site=' + site_a, cookie=False)[0], 401)
        self.assertEqual(self.request('POST', '/api/register', json.dumps({'origin': self.origin}), cookie=False)[0], 401)
        self.cookie = None
        cookie_b = self.signup('another@example.test')
        site_b = self.register('other.test')
        self.assertEqual(self.request('GET', '/dashboard?site=' + site_a)[0], 404)
        sites = json.loads(self.request('GET', '/api/sites')[1])['sites']
        self.assertEqual([s['site_id'] for s in sites], [site_b])
        self.cookie = cookie_a
        self.assertEqual(self.request('GET', '/dashboard?site=' + site_a)[0], 200)
        self.assertEqual(self.request('GET', '/dashboard?site=' + site_b)[0], 404)
        self.assertNotEqual(cookie_a, cookie_b)
        with sqlite3.connect(self.db) as conn:
            records = conn.execute('SELECT email,salt,digest FROM credentials ORDER BY email').fetchall()
            self.assertEqual(len(records), 2)
            self.assertNotEqual(records[0][1], records[1][1])
            self.assertNotEqual(records[0][2], records[1][2])
            self.assertNotIn('fictional-password', str(records))
            tokens = conn.execute('SELECT token_hash FROM sessions').fetchall()
            self.assertTrue(all(len(x[0]) == 64 and x[0] not in cookie_a and x[0] not in cookie_b for x in tokens))

    def test_session_logout_expiration_rotation_and_cookie_flags(self):
        site = self.register()
        old = self.cookie
        payload = json.dumps({'email': 'OWNER@example.test', 'password': 'fictional-password'})
        self.assertEqual(self.request('POST', '/api/login', payload)[0], 200)
        header = self.last_headers['Set-Cookie']
        self.assertIn('HttpOnly', header)
        self.assertIn('SameSite=Lax', header)
        self.assertIn('Path=/', header)
        renewed = header.split(';', 1)[0]
        self.assertNotEqual(old, renewed)
        self.assertEqual(self.request('GET', '/dashboard?site=' + site)[0], 401)
        self.cookie = renewed
        self.assertEqual(self.request('GET', '/dashboard?site=' + site)[0], 200)
        self.assertEqual(self.request('POST', '/api/logout', '{}')[0], 200)
        self.assertIn('Max-Age=0', self.last_headers['Set-Cookie'])
        self.assertEqual(self.request('GET', '/dashboard?site=' + site)[0], 401)
        self.cookie = None
        self.assertEqual(self.request('POST', '/api/login', payload)[0], 200)
        self.cookie = self.last_headers['Set-Cookie'].split(';', 1)[0]
        with patch('zerotrack.time.time', return_value=zerotrack.time.time() + zerotrack.SESSION_LIFETIME + 1):
            self.assertEqual(self.request('GET', '/dashboard?site=' + site)[0], 401)

    def test_wrong_credentials_and_csrf_and_host(self):
        status, _ = self.request('POST', '/api/login', json.dumps({'email':'owner@example.test','password':'wrong-password-1'}), cookie=False)
        self.assertEqual(status, 401)
        self.assertNotIn('Set-Cookie', self.last_headers)
        self.assertEqual(self.request('POST','/api/login',json.dumps({'email':'missing@example.test','password':'wrong-password-1'}), cookie=False)[0], 401)
        self.assertEqual(self.request('POST','/api/signup',json.dumps({'email':'owner@example.test','password':'fictional-password'}), cookie=False)[0], 409)
        self.assertEqual(self.request('POST','/api/register',json.dumps({'origin':self.origin}),origin='https://evil.test')[0], 403)
        self.assertEqual(self.request('POST','/api/register',json.dumps({'origin':self.origin}),headers={'Content-Type':'text/plain'})[0],415)
        self.assertEqual(self.request('GET','/api/sites',headers={'Host':'evil.test'})[0],400)
        self.assertEqual(self.request('POST','/api/register','{"origin":"https://example.test","origin":"https://evil.test"}')[0],400)
        self.assertEqual(self.request('POST','/api/register',json.dumps({'origin':'https://user:pass@example.test'}))[0],400)

    def test_live_collection_origin_demarcation_and_pseudonym_scope(self):
        site = self.register()
        second = self.register()
        demo = self.register(demo=True)
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(conn.execute('SELECT COUNT(*) FROM pageviews WHERE site_id=?',(site,)).fetchone()[0],0)
        def record(sid, origin=None):
            return self.request('POST','/api/track',json.dumps({'site_id':sid,'path':'/landing','load_time':None,'interactions':10}),
                                cookie=False,origin=origin,headers={'Content-Type':'text/plain'})
        self.assertEqual(record(site,'https://evil.test')[0],403)
        self.assertEqual(record(site,'null')[0],403)
        self.assertEqual(record(demo)[0],404)
        now = 86400 * 30000 + 10
        with patch('zerotrack.time.time',return_value=now):
            self.assertEqual(record(site)[0],200)
            self.assertEqual(self.last_headers['Access-Control-Allow-Origin'],self.origin)
            self.assertEqual(record(site)[0],200)
            self.assertEqual(record(second)[0],200)
        with patch('zerotrack.time.time',return_value=now+86400):
            self.assertEqual(record(site)[0],200)
        with sqlite3.connect(self.db) as conn:
            rows = conn.execute('SELECT site_id,session_hash,load_time FROM pageviews ORDER BY id').fetchall()
        self.assertEqual(len(rows),4)
        self.assertEqual(rows[0][1],rows[1][1])
        self.assertNotEqual(rows[0][1],rows[2][1])
        self.assertNotEqual(rows[0][1],rows[3][1])
        self.assertIsNone(rows[0][2])
        self.assertEqual(len(rows[0][1]),32)
        self.assertEqual(self.request('POST','/api/track',json.dumps({'site_id':site,'path':'/page?email=private'}))[0],400)
        self.assertEqual(self.request('POST','/api/track',json.dumps({'site_id':site,'path':'\ud800'}))[0],400)
        self.assertIn('Synthetic demo',self.request('GET','/dashboard?site='+demo)[1])
        self.assertIn('Live collection',self.request('GET','/dashboard?site='+site)[1])
        self.assertIn("var script = document.currentScript;",self.request('GET','/track.js')[1])
        self.assertNotIn("http://127.0.0.1:8081/api/track",self.request('GET','/track.js')[1])

    def test_migration_preserves_legacy_rows_without_ownership(self):
        # Create the old schema in a distinct temporary file, then initialize twice.
        old_path = Path(self.tmp.name) / 'legacy.db'
        with sqlite3.connect(old_path) as conn:
            conn.execute('CREATE TABLE accounts(id TEXT PRIMARY KEY,name TEXT)')
            conn.execute('CREATE TABLE sites(id TEXT PRIMARY KEY,account_id TEXT,domain TEXT)')
            conn.execute("INSERT INTO accounts VALUES ('legacy_owner','User')")
            conn.execute("INSERT INTO sites VALUES ('legacy_site','legacy_owner','example.test')")
        with patch.object(zerotrack,'DB_FILE',str(old_path)):
            zerotrack.init_db()
            zerotrack.init_db()
            with sqlite3.connect(old_path) as conn:
                self.assertEqual(conn.execute("SELECT mode FROM sites WHERE id='legacy_site'").fetchone(),('legacy',))
            self.cookie = None
            self.signup('new@example.test')
            self.assertEqual(self.request('GET','/dashboard?site=legacy_site')[0],404)
            self.assertEqual(json.loads(self.request('GET','/api/sites')[1])['sites'],[])
            self.assertEqual(self.request('POST','/api/track',json.dumps({'site_id':'legacy_site'}))[0],404)

    def test_actual_demo_seed_only_demo_and_site_capacity(self):
        self.seed_patch.stop()
        try:
            live = self.register()
            demo = self.register(demo=True)
            with sqlite3.connect(self.db) as conn:
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM pageviews WHERE site_id=?", (live,)).fetchone()[0], 0)
                self.assertGreater(conn.execute("SELECT COUNT(*) FROM pageviews WHERE site_id=?", (demo,)).fetchone()[0], 0)
                with self.assertRaises(ValueError):
                    zerotrack.auto_seed_traffic(live, conn)
        finally:
            self.seed_patch.start()
        self.register(demo=True)
        self.register(demo=True)
        self.assertEqual(self.request('POST','/api/register',json.dumps({'origin':self.origin,'demo':True}))[0],409)


    def test_database_busy_returns_503_without_partial_demo(self):
        def partial_seed(site_id, conn):
            conn.execute("INSERT INTO pageviews(timestamp,site_id,path,session_hash) VALUES (?,?,?,?)",
                         (int(zerotrack.time.time()),site_id,"/partial","synthetic"))
            exc = sqlite3.OperationalError("database is locked")
            exc.sqlite_errorcode = sqlite3.SQLITE_BUSY
            raise exc
        with patch('zerotrack.auto_seed_traffic', side_effect=partial_seed):
            self.assertEqual(self.request('POST','/api/register',json.dumps({'origin':self.origin,'demo':True}))[0],503)
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM sites").fetchone()[0],0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM pageviews").fetchone()[0],0)
        self.assertEqual(self.request('POST','/api/register',json.dumps({'origin':self.origin}))[0],200)

    def test_lock_contention_rejected_and_recovers(self):
        with sqlite3.connect(self.db) as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                with patch.object(zerotrack,'DB_TIMEOUT',0.05):
                    self.assertEqual(self.request('POST','/api/register',json.dumps({'origin':self.origin}))[0],503)
            finally:
                conn.rollback()
        self.assertEqual(self.request('POST','/api/register',json.dumps({'origin':self.origin}))[0],200)

    def test_dashboard_snapshot_survives_concurrent_writer(self):
        site = self.register()
        now = int(zerotrack.time.time())
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(conn.execute("PRAGMA journal_mode").fetchone()[0],"wal")
            conn.execute("INSERT INTO pageviews(timestamp,site_id,path,load_time,bot_prob,session_hash) VALUES (?,?,?,?,?,?)",
                         (now, site, "/before", 100, 0.1, "before"))
        original = zerotrack.connect_db
        inserted = []
        def inject(sql):
            # Runs before the bot-count query, after the first summary read.
            if not inserted and sql.startswith("SELECT COUNT(*) FROM pageviews") and "bot_prob >=" in sql:
                with sqlite3.connect(self.db, timeout=0.5) as writer:
                    writer.execute("INSERT INTO pageviews(timestamp,site_id,path,load_time,bot_prob,session_hash) VALUES (?,?,?,?,?,?)",
                                   (now, site, "/after", 900, 0.1, "after"))
                inserted.append(True)
        @contextmanager
        def hooked():
            with original() as conn:
                conn.set_trace_callback(inject)
                yield conn
        with patch('zerotrack.connect_db',hooked), patch('zerotrack.generate_dark_svg_chart',wraps=zerotrack.generate_dark_svg_chart) as chart:
            html = zerotrack.get_dashboard_html(site,7)
        self.assertTrue(inserted,"writer did not execute")
        self.assertIn('Daily visitor IDs</div><div class="metric-val">1',html)
        self.assertIn('Avg. Load Time</div><div class="metric-val">100 ms',html)
        self.assertEqual(sum(chart.call_args.args[0].values()),1)
        self.assertNotIn('/after',html)
        refreshed = zerotrack.get_dashboard_html(site,7)
        self.assertIn('Daily visitor IDs</div><div class="metric-val">2',refreshed)
        self.assertIn('/after',refreshed)


class ConcurrencyTests(unittest.TestCase):
    def test_slow_request_does_not_block_and_capacity_recovers(self):
        entered = queue.Queue()
        ended = queue.Queue()

        class BlockingHandler(zerotrack.ZeroTrackHandler):
            def do_POST(self):
                entered.put(True)
                try:
                    super().do_POST()
                finally:
                    ended.put(True)

        class TestServer(zerotrack.BoundedHTTPServer):
            def process_request_thread(self, request, client_address):
                try:
                    super().process_request_thread(request, client_address)
                finally:
                    # Signal after the shared semaphore has been released.
                    ended.put("released")

        server = TestServer(('127.0.0.1', 0), BlockingHandler,max_connections=2)
        thread = threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        sockets=[]
        try:
            def begin_slow():
                sock = socket.create_connection(('127.0.0.1',server.server_port), timeout=2)
                sockets.append(sock)
                sock.sendall(("POST /api/signup HTTP/1.1\r\n"
                              f"Host: 127.0.0.1:{server.server_port}\r\n"
                              "Content-Type: application/json\r\n"
                              "Content-Length: 2\r\n\r\n{").encode("ascii"))
                self.assertTrue(entered.get(timeout=2))
                return sock
            def get_home():
                conn = HTTPConnection('127.0.0.1',server.server_port,timeout=2)
                try:
                    conn.request("GET","/")
                    response = conn.getresponse()
                    status = response.status
                    response.read()
                    return status
                finally:
                    conn.close()
            def wait_release():
                self.assertEqual(ended.get(timeout=2),"released")

            first = begin_slow()
            self.assertEqual(get_home(),200)
            wait_release()
            second = begin_slow()
            # Both slots are intentionally held by incomplete headers/body.
            saturated = socket.create_connection(('127.0.0.1',server.server_port),timeout=2)
            sockets.append(saturated)
            response = saturated.recv(1024)
            self.assertIn(b"HTTP/1.1 503 Service Unavailable",response)
            # Complete invalid payloads; no database or credentials needed.
            for sock in (first,second):
                sock.sendall(b"}")
                self.assertIn(b"400",sock.recv(1024))
            values=[ended.get(timeout=2) for _ in range(4)]
            self.assertEqual(values.count("released"),2)
            self.assertEqual(get_home(),200)
            wait_release()
        finally:
            for sock in sockets:
                sock.close()
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)


if __name__ == '__main__':
    unittest.main()
