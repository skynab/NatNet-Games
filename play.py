#!/usr/bin/env python3
"""NatNet Games: streams rigid bodies from Motive to mini-games in your browser.

    python3 play.py --sim                    try it without a mocap system
    python3 play.py                          Motive on this computer
    python3 play.py --server 192.168.1.20    Motive on another computer
"""
import argparse
import collections
import json
import pathlib
import threading
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from server.natnet import NatNetClient
from server.simulator import Simulator

WEB = pathlib.Path(__file__).resolve().parent / "web"


class Hub:
    """Fans frames out to every connected browser."""

    def __init__(self, z_up=False):
        self.z_up = z_up
        self.cond = threading.Condition()
        self.queues = {}

    def frame(self, number, t, bodies):
        rows = []
        for id_, p, q, _error, ok in bodies:
            if self.z_up:
                p, q = (p[0], p[2], -p[1]), (q[0], q[2], -q[1], q[3])
            rows.append([id_, *(round(v, 6) for v in p), *(round(v, 6) for v in q), int(ok)])
        with self.cond:
            for queue in self.queues.values():
                queue.append([t, rows])
            self.cond.notify_all()


class Handler(SimpleHTTPRequestHandler):
    disable_nagle_algorithm = True
    hub = client = sim = None
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(WEB), **k)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path == "/stream":
            return self.stream()
        super().do_GET()

    def status(self):
        c = self.client
        return {"connected": c.connected, "app": c.app, "server": c.server, "sim": bool(self.sim),
                "version": ".".join(map(str, c.version)) if c.version else None,
                "transport": c.transport, "names": c.names, "error": c.error}

    def stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        queue = collections.deque(maxlen=2000)
        with self.hub.cond:
            self.hub.queues[id(queue)] = queue
        sent = None
        try:
            while True:
                with self.hub.cond:
                    if not queue:
                        self.hub.cond.wait(0.5)
                    frames = list(queue)
                    queue.clear()
                status = json.dumps(self.status())
                out = ""
                if status != sent:
                    out, sent = "event: status\ndata: %s\n\n" % status, status
                if frames:
                    out += "data: %s\n\n" % json.dumps(frames, separators=(",", ":"))
                self.wfile.write((out or ": idle\n\n").encode())
        except OSError:
            pass  # the browser went away
        finally:
            with self.hub.cond:
                self.hub.queues.pop(id(queue), None)

    def do_POST(self):
        # Requiring JSON keeps other web pages from posting here.
        if self.path != "/sim" or not self.sim or \
                self.headers.get("Content-Type") != "application/json":
            return self.send_error(404)
        try:
            size = min(int(self.headers.get("Content-Length", 0)), 10000)
            for command in json.loads(self.rfile.read(size)):
                self.sim.command(command)
        except (ValueError, KeyError, IndexError, TypeError):
            return self.send_error(400)
        self.send_response(204)
        self.end_headers()


def main():
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--sim", action="store_true", help="use two simulated rigid bodies")
    p.add_argument("--server", default="127.0.0.1", help="address of the computer running Motive")
    p.add_argument("--local", default="0.0.0.0", help="this computer's address on the Motive network")
    p.add_argument("--mode", choices=["auto", "multicast", "unicast"], default="auto",
                   help="transport; auto asks Motive")
    p.add_argument("--command-port", type=int, default=1510)
    p.add_argument("--data-port", type=int, default=1511)
    p.add_argument("--z-up", action="store_true", help="Motive is set to stream with Z up")
    p.add_argument("--port", type=int, default=8080, help="web page port")
    p.add_argument("--host", default="127.0.0.1",
                   help="web page address; 0.0.0.0 lets other devices on the network open it")
    p.add_argument("--no-browser", action="store_true")
    a = p.parse_args()

    hub = Hub(a.z_up)
    if a.sim:
        Handler.sim = Simulator().start()
        a.server, a.local, a.mode = "127.0.0.1", "127.0.0.1", "unicast"
        a.command_port, hub.z_up = Handler.sim.port, False
    Handler.hub = hub
    Handler.client = NatNetClient(a.server, a.local, a.mode, a.command_port, a.data_port,
                                  on_frame=hub.frame).start()
    web = ThreadingHTTPServer((a.host, a.port), Handler)
    web.daemon_threads = True
    url = "http://localhost:%d" % a.port
    print("NatNet Games: %s\nSource: %s\nCtrl-C to stop." % (
        url, "simulator" if a.sim else "Motive at " + a.server), flush=True)
    if not a.no_browser:
        threading.Timer(0.5, webbrowser.open, (url,)).start()
    try:
        web.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
