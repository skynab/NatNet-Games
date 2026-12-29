"""A stand-in for Motive: two rigid bodies streamed over real NatNet packets.

The bodies are steered from the browser (sim pads, or the autoplay bots), with
hand tremor and sensor noise added so that the scores look plausible.
"""
import math
import random
import socket
import struct
import threading
import time

from . import natnet as nn

G = 9.81
FLOOR = 0.05  # pivot height of a body resting on the floor


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz)


class Body:
    def __init__(self, id_, name, pos):
        self.id, self.name = id_, name
        self.pos, self.target, self.vel = list(pos), list(pos), [0.0, 0.0, 0.0]
        self.quat = (0.0, 0.0, 0.0, 1.0)
        self.spin = 0.0        # rad/s about vertical
        self.thrown = False
        self.tremor = [0.0, 0.0, 0.0]
        self.hand = random.uniform(0.5, 0.9)

    def command(self, c):
        if "pos" in c:
            self.target = [float(v) for v in c["pos"]]
            self.target[1] = max(FLOOR, self.target[1])
            self.thrown = False
        if "spin" in c:
            self.spin = float(c["spin"])
        if "throw" in c and not self.thrown:
            self.vel, self.thrown = [float(v) for v in c["throw"]], True

    def step(self, dt):
        if self.thrown:
            self.vel[1] -= G * dt
            for i in range(3):
                self.pos[i] += self.vel[i] * dt
            if self.pos[1] <= FLOOR:
                self.pos[1] = FLOOR
                bounce = -0.3 * self.vel[1]
                self.vel[1] = bounce if bounce > 0.4 else 0.0
                keep = 0.6 if bounce > 0.4 else math.exp(-6 * dt)
                self.vel[0] *= keep
                self.vel[2] *= keep
        else:
            k = 1 - math.exp(-dt / 0.05)
            for i in range(3):
                self.pos[i] += (self.target[i] - self.pos[i]) * k
        a = self.spin * dt / 2
        self.quat = qmul((0.0, math.sin(a), 0.0, math.cos(a)), self.quat)
        n = math.sqrt(sum(v * v for v in self.quat))
        self.quat = tuple(v / n for v in self.quat)

    def sample(self, dt):
        held = not self.thrown and self.pos[1] > FLOOR + 0.02
        k = math.exp(-dt / 0.25)
        amp = 0.0008 * self.hand if held else 0.0
        out = []
        for i in range(3):
            self.tremor[i] = self.tremor[i] * k + random.gauss(0, amp * math.sqrt(1 - k * k))
            out.append(self.pos[i] + self.tremor[i] + random.gauss(0, 0.00003))
        return out


def section(count, body=b""):
    return struct.pack("<iI", count, len(body)) + body


def build_frame(number, t, bodies, version=(4, 1)):
    """bodies: (id, pos, quat, error, tracked). Version 4.1 or later."""
    rb = b"".join(struct.pack("<i3f4ffh", i, *p, *q, e, int(ok)) for i, p, q, e, ok in bodies)
    out = struct.pack("<i", number) + section(0) + section(0) + section(len(bodies), rb)
    out += section(0) * (7 if version >= (4, 5) else 5)
    out += struct.pack("<IIdQQQIIhi", 0, 0, t, 0, 0, 0, 0, 0, 0, 0)
    return struct.pack("<HH", nn.FRAMEOFDATA, len(out)) + out


def build_names(names, version=(4, 1)):
    out = struct.pack("<i", len(names))
    for id_, name in names.items():
        d = name.encode() + b"\0" + struct.pack("<ii3f", id_, -1, 0, 0, 0)
        if version >= (4, 2):
            d += struct.pack("<4f", 0, 0, 0, 1)
        d += struct.pack("<i", 0)
        out += struct.pack("<iI", 1, len(d)) + d
    return struct.pack("<HH", nn.MODELDEF, len(out)) + out


class Simulator:
    """A unicast NatNet 4.1 server on loopback. `port` is chosen by the OS."""
    version = (4, 1)

    def __init__(self, rate=120, port=0):
        self.rate = rate
        self.bodies = [Body(1, "Sim A", (-0.6, 1.1, 0)), Body(2, "Sim B", (0.6, 1.1, 0))]
        self.lock = threading.Lock()
        self.clients = {}
        self.stopped = threading.Event()
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.bind(("127.0.0.1", port))
        self.port = self.sock.getsockname()[1]

    def start(self):
        threading.Thread(target=self._commands, daemon=True).start()
        threading.Thread(target=self._stream, daemon=True).start()
        return self

    def stop(self):
        self.stopped.set()
        self.sock.close()

    def command(self, c):
        with self.lock:
            self.bodies[int(c["i"])].command(c)

    def _commands(self):
        while not self.stopped.is_set():
            try:
                data, addr = self.sock.recvfrom(65535)
            except OSError:
                continue
            message = struct.unpack_from("<H", data)[0] if len(data) >= 2 else None
            if message in (nn.CONNECT, nn.KEEPALIVE):
                self.clients[addr] = time.monotonic()
            if message == nn.CONNECT:
                info = b"Simulator".ljust(256, b"\0") + bytes((1, 0, 0, 0)) + bytes(
                    self.version + (0, 0)) + struct.pack("<QHB4B", 10 ** 7, 1511, 0, 239, 255, 42, 99)
                self.sock.sendto(struct.pack("<HH", nn.SERVERINFO, len(info)) + info, addr)
            elif message == nn.REQUEST_MODELDEF:
                self.sock.sendto(build_names({b.id: b.name for b in self.bodies}, self.version), addr)
            elif message == nn.REQUEST:
                if data[4:].startswith(b"Bitstream"):
                    text = b"Bitstream,%d.%d\0" % self.version
                    self.sock.sendto(struct.pack("<HH", nn.RESPONSE, len(text)) + text, addr)

    def _stream(self):
        dt, number, start = 1 / self.rate, 0, time.monotonic()
        while not self.stopped.is_set():
            wait = start + number * dt - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            number += 1
            with self.lock:
                for b in self.bodies:
                    b.step(dt)
                sample = [(b.id, b.sample(dt), b.quat, 0.0002, True) for b in self.bodies]
            packet = build_frame(number, number * dt, sample, self.version)
            for addr, seen in list(self.clients.items()):
                if time.monotonic() - seen > 10:
                    del self.clients[addr]
                    continue
                try:
                    self.sock.sendto(packet, addr)
                except OSError:
                    pass
