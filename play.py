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
import socket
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


class Link:
    """The current data source. connect() replaces it while the page stays open."""
    FIELDS = {"sim": bool, "server": str, "local": str, "mode": str, "z_up": bool}

    def __init__(self, hub, sim=False, server="127.0.0.1", local="0.0.0.0", mode="auto",
                 z_up=False, command_port=1510, data_port=1511):
        self.hub = hub
        self.config = {"sim": sim, "server": server, "local": local, "mode": mode, "z_up": z_up}
        self.command_port, self.data_port = command_port, data_port
        self.client = self.simulator = None
        self.lock = threading.Lock()

    def connect(self, changes=None):
        """Drop the connection and start afresh. Raises ValueError, leaving the old
        connection running, if the new settings cannot work."""
        changes = changes or {}
        for key, value in changes.items():
            if key not in self.FIELDS or not isinstance(value, self.FIELDS[key]):
                raise ValueError("Unknown setting: %s" % key)
        with self.lock:
            config = {**self.config, **changes}
            if config["mode"] not in ("auto", "multicast", "unicast"):
                raise ValueError("Unknown transport: %s" % config["mode"])
            simulator = None
            if config["sim"]:
                simulator = self.simulator or Simulator().start()
                client = NatNetClient("127.0.0.1", "127.0.0.1", "unicast", simulator.port,
                                      on_frame=self.hub.frame)
            else:
                config["server"] = config["server"].strip()
                config["local"] = config["local"].strip() or "0.0.0.0"
                try:
                    server = socket.gethostbyname(config["server"] or "?")
                except (OSError, UnicodeError):
                    raise ValueError("Cannot find a computer at \"%s\"" % config["server"])
                try:
                    client = NatNetClient(server, socket.gethostbyname(config["local"]),
                                          config["mode"], self.command_port, self.data_port,
                                          on_frame=self.hub.frame)
                except (OSError, UnicodeError):
                    raise ValueError("%s is not an address of this computer" % config["local"])
            if self.client:
                self.client.stop()
            if self.simulator and not simulator:
                self.simulator.stop()
            self.hub.z_up = config["z_up"] and not config["sim"]
            self.config, self.simulator, self.client = config, simulator, client
            client.start()
        return self

    def status(self):
        c = self.client
        return {"connected": c.connected, "app": c.app, "server": self.config["server"],
                "sim": self.config["sim"], "config": self.config,
                "version": ".".join(map(str, c.version)) if c.version else None,
                "transport": c.transport, "names": c.names, "error": c.error}


class Handler(SimpleHTTPRequestHandler):
    disable_nagle_algorithm = True
    hub = link = None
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
                status = json.dumps(self.link.status())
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
        if self.path not in ("/sim", "/connect") or \
                self.headers.get("Content-Type") != "application/json":
            return self.send_error(404)
        problem = None
        try:
            size = min(int(self.headers.get("Content-Length", 0)), 10000)
            body = json.loads(self.rfile.read(size))
            if self.path == "/connect":
                if not isinstance(body, dict):
                    raise ValueError("Expected an object")
                self.link.connect(body)
            elif self.link.simulator:
                for command in body:
                    self.link.simulator.command(command)
        except (ValueError, KeyError, IndexError, TypeError) as e:
            problem = str(e).encode()
        self.send_response(400 if problem is not None else 204)
        if problem is not None:
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(problem)))
        self.end_headers()
        if problem:
            self.wfile.write(problem)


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

    Handler.hub = Hub()
    Handler.link = Link(Handler.hub, a.sim, a.server, a.local, a.mode, a.z_up,
                        a.command_port, a.data_port)
    try:
        Handler.link.connect()
    except ValueError as e:
        p.error(str(e))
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
