"""python3 -m unittest discover tests"""
import json
import pathlib
import struct
import sys
import threading
import time
import unittest
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import play  # noqa: E402
from server import natnet as nn, simulator as sim  # noqa: E402

BODY = (7, (1.0, 2.0, 3.0), (0.0, 0.0, 0.0, 1.0), 0.5, True)


class Parsing(unittest.TestCase):
    def test_sized_versions(self):
        for v in ((4, 1), (4, 2), (4, 4), (4, 5)):
            packet = sim.build_frame(42, 12.5, [BODY, (8, *BODY[1:4], False)], v)
            number, t, bodies, params = nn.parse_frame(packet[4:], v)
            self.assertEqual((number, t, params), (42, 12.5, 0))
            self.assertEqual(bodies, [BODY, (8, *BODY[1:4], False)])
            names = nn.parse_rigid_body_names(sim.build_names({7: "A", 9: "Bé"}, v)[4:], v)
            self.assertEqual(names, {7: "A", 9: "Bé"})

    def test_unsized_frame_with_marker_sets(self):
        rb = struct.pack("<i7ffh", 7, 1, 2, 3, 0, 0, 0, 1, 0.5, 1)
        data = (struct.pack("<ii", 5, 1) + b"Set\0" + struct.pack("<i6f", 2, *range(6)) +
                struct.pack("<i3f", 1, 0, 0, 0) + struct.pack("<i", 1) + rb)
        self.assertEqual(nn.parse_frame(data, (3, 1)), (5, None, [BODY], 0))

    def test_unsized_names(self):
        for v, tail in (((3, 0), b""), ((4, 0), b"m1\0")):
            rb = b"Disc\0" + struct.pack("<ii3fi", 3, -1, 0, 0, 0, 1) + struct.pack("<3fi", 0, 0, 0, 0) + tail
            data = (struct.pack("<ii", 3, 0) + b"Set\0" + struct.pack("<i", 1) + b"mk\0" +
                    struct.pack("<i", 1) + rb + struct.pack("<i", 1) + rb.replace(b"Disc", b"Cube"))
            self.assertEqual(nn.parse_rigid_body_names(data, v), {3: "Cube"})

    def test_client_against_simulator(self):
        s = sim.Simulator().start()
        frames = []
        c = nn.NatNetClient("127.0.0.1", "127.0.0.1", command_port=s.port,
                            on_frame=lambda *f: frames.append(f)).start()
        time.sleep(1.5)
        c.stop()
        self.assertTrue(c.connected)
        self.assertIsNone(c.error)
        self.assertEqual((c.version, c.transport), ((4, 1), "unicast"))
        self.assertEqual(c.names, {1: "Sim A", 2: "Sim B"})
        self.assertGreater(len(frames), 100)
        self.assertAlmostEqual(frames[1][1] - frames[0][1], 1 / 120, places=6)


class Bridge(unittest.TestCase):
    def test_browser_stream_and_controls(self):
        hub = play.Hub()

        class Handler(play.Handler):
            pass
        Handler.hub, Handler.link = hub, play.Link(hub, sim=True).connect()
        web = play.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        web.daemon_threads = True
        threading.Thread(target=web.serve_forever, daemon=True).start()
        url = "http://127.0.0.1:%d" % web.server_port
        body = json.dumps([{"i": 0, "pos": [1, 0.5, 2]}]).encode()
        post = urllib.request.Request(url + "/sim", body, {"Content-Type": "application/json"})
        self.assertEqual(urllib.request.urlopen(post, timeout=5).status, 204)
        last, end = None, time.monotonic() + 2
        with urllib.request.urlopen(url + "/stream", timeout=5) as r:
            while time.monotonic() < end:
                line = r.readline()
                if line.startswith(b"data: ["):
                    last = json.loads(line[6:])[-1]
        web.shutdown()
        web.server_close()
        Handler.link.client.stop()
        Handler.link.simulator.stop()
        rows = last[1]
        self.assertEqual([row[0] for row in rows], [1, 2])
        for got, want in zip(rows[0][1:4], (1, 0.5, 2)):
            self.assertAlmostEqual(got, want, delta=0.01)

    def test_reconnect(self):
        hub = play.Hub()
        frames = hub.queues[0] = []
        link = play.Link(hub, sim=True).connect()
        first = link.client
        time.sleep(1)
        link.connect()
        self.assertIsNot(link.client, first)
        del frames[:]
        time.sleep(1.5)
        self.assertTrue(link.client.connected)
        times = [t for t, _ in frames]
        self.assertGreater(len(times), 60)
        self.assertEqual(len(times), len(set(times)))  # the old client has let go

        # Settings that cannot work leave the running connection alone.
        good = link.client
        for bad in ({"sim": False, "server": ""}, {"sim": False, "local": "203.0.113.9"},
                    {"mode": "pigeon"}, {"port": 1}, {"sim": "yes"}):
            with self.assertRaises(ValueError):
                link.connect(bad)
        self.assertIs(link.client, good)
        self.assertTrue(link.config["sim"])

        # From the simulator to a "Motive" on this computer and back
        motive = sim.Simulator().start()
        link.command_port = motive.port
        link.connect({"sim": False, "server": "127.0.0.1", "local": "127.0.0.1", "z_up": True})
        self.assertIsNone(link.simulator)
        self.assertTrue(hub.z_up)
        time.sleep(1.2)
        self.assertTrue(link.client.connected)
        motive.stop()
        link.connect({"sim": True})
        self.assertFalse(hub.z_up)
        time.sleep(1.2)
        self.assertTrue(link.client.connected)
        link.client.stop()
        link.simulator.stop()

    def test_z_up_becomes_y_up(self):
        hub = play.Hub(z_up=True)
        queue = hub.queues[0] = []
        hub.frame(1, 0.0, [(1, (1.0, 2.0, 3.0), (0.1, 0.2, 0.3, 0.9), 0.0, True)])
        self.assertEqual(queue[0][1][0], [1, 1.0, 3.0, -2.0, 0.1, 0.3, -0.2, 0.9, 1])


if __name__ == "__main__":
    unittest.main()
