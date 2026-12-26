import json
import sqlite3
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
        self.server = zerotrack.HTTPServer(('127.0.0.1', 0), zerotrack.ZeroTrackHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.seed_patch.stop()
        self.db_patch.stop()
        self.tmp.cleanup()

    def request(self, method, path, body=None):
        with_connection = HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
        try:
            with_connection.request(method, path, body=body, headers={'Content-Type': 'application/json'})
            response = with_connection.getresponse()
            return response.status, response.read().decode()
        finally:
            with_connection.close()

    def register(self, domain='example.test'):
        status, body = self.request('POST', '/api/register', json.dumps({'domain': domain}))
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
        site = self.register('Example & Co.')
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
                self.assertIn('Unique visitors</div><div class="metric-val">2', html)
                self.assertEqual(sum(data.values()), 2)
                self.assertIn('Bots Blocked (ML)</div><div class="metric-val" style="color:#ef4444;">1', html)
                self.assertIn('Avg. Load Time</div><div class="metric-val">0 ms', html)
                self.assertIn('2 / 500 Connections', html)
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


if __name__ == '__main__':
    unittest.main()
