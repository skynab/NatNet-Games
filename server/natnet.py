"""A small NatNet client: rigid bodies and timestamps only.

Speaks the wire protocol directly, so it needs neither the native SDK libraries
nor any Python packages. Supports bitstream 3.0 and later.
"""
import socket
import struct
import threading
import time

CONNECT, SERVERINFO, REQUEST, RESPONSE = 0, 1, 2, 3
REQUEST_MODELDEF, MODELDEF, FRAMEOFDATA, KEEPALIVE = 4, 5, 7, 10

_RIGID_BODY = struct.Struct("<i7ffh")  # id, position, quaternion, mean error, params


def _i32(data, o):
    return struct.unpack_from("<i", data, o)[0]


def _cstr(data, o):
    end = data.index(b"\0", o)
    return data[o:end].decode("utf-8", "replace"), end + 1


def parse_frame(data, version):
    """Decode a frame payload into (frame number, timestamp or None, bodies, params).

    A body is (id, (x, y, z), (qx, qy, qz, qw), mean marker error, tracked).
    """
    sized = version >= (4, 1)  # every section carries its byte count
    number, o = _i32(data, 0), 4

    # Marker sets
    count, o = _i32(data, o), o + 4
    if sized:
        o += 4 + _i32(data, o)
    else:
        for _ in range(count):
            _, o = _cstr(data, o)
            o += 4 + 12 * _i32(data, o)

    # Legacy unlabelled markers
    count, o = _i32(data, o), o + 4
    o += (4 if sized else 0) + 12 * count

    # Rigid bodies
    count, o = _i32(data, o), o + 4
    end = None
    if sized:
        end = o + 4 + _i32(data, o)
        o += 4
    bodies = []
    for _ in range(count):
        v = _RIGID_BODY.unpack_from(data, o)
        o += _RIGID_BODY.size
        bodies.append((v[0], v[1:4], v[4:8], v[8], bool(v[9] & 1)))

    if not sized:
        # Older streams have to be decoded in full to reach the timestamp; the
        # caller falls back to arrival time instead.
        return number, None, bodies, 0

    # Skeletons, assets, labelled markers, force plates, devices (+ IMU, GPIO in 4.5)
    o = end
    for _ in range(7 if version >= (4, 5) else 5):
        o += 8 + _i32(data, o + 4)
    timestamp = struct.unpack_from("<d", data, o + 8)[0]           # after the timecode
    params = struct.unpack_from("<h", data, o + 8 + 8 + 24 + 8)[0]  # after the clocks
    return number, timestamp, bodies, params


def parse_rigid_body_names(data, version):
    """Decode a model-definition payload into {streaming id: name}."""
    names = {}
    count, o = _i32(data, 0), 4
    for _ in range(count):
        kind, o = _i32(data, o), o + 4
        end = None
        if version >= (4, 1):
            end = o + 4 + _i32(data, o)
            o += 4
        if kind == 1:
            name, o = _cstr(data, o)
            names[_i32(data, o)] = name
            o += 8 + 12 + (16 if version >= (4, 2) else 0)  # ids, offset, rotation
            markers, o = _i32(data, o), o + 4
            o += 16 * markers
            if version >= (4, 0) and end is None:
                for _ in range(markers):
                    _, o = _cstr(data, o)
        elif kind == 0 and end is None:
            _, o = _cstr(data, o)
            markers, o = _i32(data, o), o + 4
            for _ in range(markers):
                _, o = _cstr(data, o)
        elif end is None:
            break  # unsized type we do not read; rigid bodies come before these
        if end is not None:
            o = end
    return names


class NatNetClient:
    """Connects to Motive, keeps the connection alive, reports rigid bodies.

    on_frame(number, timestamp, bodies) runs on a receive thread.
    """

    def __init__(self, server, local="0.0.0.0", mode="auto", command_port=1510,
                 data_port=1511, multicast="239.255.42.99", on_frame=None):
        self.server, self.local, self.mode = server, local, mode
        self.command_port, self.data_port, self.multicast = command_port, data_port, multicast
        self.on_frame = on_frame or (lambda *a: None)
        self.version = None       # bitstream version, once known
        self.app = ""
        self.names = {}
        self.transport = None
        self.error = None
        self.last_reply = 0.0
        self.last_frame = 0.0
        self._last_defs = 0.0
        self._last_number = None
        self._stop = threading.Event()
        self._data = None
        self._cmd = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self._cmd.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1 << 20)
        self._cmd.bind((local, 0))
        self._cmd.settimeout(0.5)

    def start(self):
        threading.Thread(target=self._receive, args=(self._cmd,), daemon=True).start()
        threading.Thread(target=self._maintain, daemon=True).start()
        return self

    def stop(self):
        self._stop.set()
        for s in (self._cmd, self._data):
            if s:
                s.close()

    @property
    def connected(self):
        return self.version is not None and time.monotonic() - max(
            self.last_reply, self.last_frame) < 5

    @property
    def _quiet(self):
        return time.monotonic() - max(self.last_reply, self.last_frame) > 2.5

    def _send(self, message, payload=b""):
        try:
            self._cmd.sendto(struct.pack("<HH", message, len(payload)) + payload,
                             (self.server, self.command_port))
        except OSError as e:
            self.error = str(e)

    def _maintain(self):
        while not self._stop.is_set():
            if self.version is None or self._quiet:
                # 264-byte sender block, then options: all zero asks for the server's
                # own bitstream version.
                self._send(CONNECT, b"Ping".ljust(270, b"\0"))
            else:
                self._send(KEEPALIVE)
                if not self.names:
                    self._request_names()
            self._stop.wait(1.0)

    def _request_names(self):
        if time.monotonic() - self._last_defs > 2:
            self._last_defs = time.monotonic()
            self._send(REQUEST_MODELDEF)

    def _receive(self, sock):
        while not self._stop.is_set():
            try:
                data, _ = sock.recvfrom(65535)
            except socket.timeout:
                continue
            except OSError as e:
                if self._stop.is_set():
                    return
                # Windows reports an unreachable server as a reset on this socket.
                self.error = str(e)
                self._stop.wait(0.2)
                continue
            try:
                self._handle(data)
            except (struct.error, ValueError, IndexError) as e:
                self.error = "Could not decode a packet (%s)" % e

    def _handle(self, data):
        if self._stop.is_set():
            return  # closed while this packet was in hand
        message, payload = struct.unpack_from("<H", data)[0], data[4:]
        if message == FRAMEOFDATA:
            if self.version is None or self.version < (3, 0):
                return
            number, timestamp, bodies, params = parse_frame(payload, self.version)
            now = time.monotonic()
            self.last_frame = now
            if number == self._last_number:
                return  # same frame over both transports, or a paused take
            self._last_number = number
            self.error = None
            if params & 0x02 or any(b[0] not in self.names for b in bodies):
                self._request_names()
            self.on_frame(number, now if timestamp is None else timestamp, bodies)
        elif message == SERVERINFO:
            self._server_info(payload)
        elif message == MODELDEF:
            self.names = parse_rigid_body_names(payload, self.version)
        elif message == RESPONSE and payload.startswith(b"Bitstream,"):
            text = payload.split(b"\0")[0].decode().split(",")[1]
            self.version = tuple(int(x) for x in text.split(".")[:2])

    def _server_info(self, payload):
        self.last_reply = time.monotonic()
        self.app = "%s %d.%d" % (_cstr(payload, 0)[0], payload[256], payload[257])
        self.version = (payload[260], payload[261])
        if self.version < (3, 0):
            self.error = "This Motive streams NatNet %d.%d; 3.0 or later is needed" % self.version
            return
        multicast = self.mode == "multicast"
        if len(payload) >= 279:
            port, flag = struct.unpack_from("<HB", payload, 272)
            self.data_port = port or self.data_port
            if self.mode == "auto":
                multicast = bool(flag)
            if flag and payload[275]:
                self.multicast = ".".join(str(b) for b in payload[275:279])
        elif self.mode == "auto":
            multicast = True
        self.transport = "multicast" if multicast else "unicast"
        if multicast and self._data is None:
            self._open_multicast()
        self._send(REQUEST, b"Bitstream\0")
        self._request_names()

    def _open_multicast(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if hasattr(socket, "SO_REUSEPORT"):
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1 << 20)
        s.settimeout(0.5)
        try:
            s.bind(("", self.data_port))
            s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP,
                         socket.inet_aton(self.multicast) + socket.inet_aton(self.local))
        except OSError as e:
            self.error = "Could not join multicast: %s" % e
            s.close()
            return
        self._data = s
        threading.Thread(target=self._receive, args=(s,), daemon=True).start()
