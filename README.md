# NatNet Games

Eight small games for one or two OptiTrack rigid bodies. A Python script reads the
NatNet stream from Motive and your browser draws the games. There is nothing to
install beyond Python 3.8 or later: no packages and no NatNet SDK.

## Play

Without a mocap system, using two simulated objects:

```bash
python3 play.py --sim
```

Autoplay lets two bots take over. Untick it to drag the objects around yourself.

With Motive on the same computer:

```bash
python3 play.py
```

With Motive on another computer, give its address, plus your own if you have more
than one network connection:

```bash
python3 play.py --server 192.168.1.20 --local 192.168.1.50
```

In Motive's streaming settings, turn on streaming and include rigid bodies. The
script asks Motive whether it is using multicast or unicast. If Motive streams with Z up, add
`--z-up`. `python3 play.py --help` lists the rest.

Pick who has which object on the menu. Number keys 1 to 8 open a game, Space starts
it, and Esc goes back.

The gear in the bottom right corner has player colors, a projector mode and countdown
length. Best scores can be hidden, or reset one game at a time. It can also reset the NatNet connection, change its address,
or switch between Motive and the simulator without restarting. Connection changes last
until you stop `play.py`; the rest are remembered by your browser.

### Pointing with an object

Settings can also turn either player's object into a pointer, so nobody has to walk back
to the keyboard. Hold it where the top left of the screen should be, then the bottom
right. That area can be a small box in front of you or the corners of the real screen,
facing any way.

**Show me** in settings demonstrates all of this with a simulated object. If you are
connected to Motive it switches to the simulator and back again.

Linger on a game for 1.5 seconds to play one round. The result stays up for 8 seconds,
then the menu returns, or linger on Play again. The pointer is off during a round, so
use Esc to leave one early.

## Games

| Game | Goal | Players | Measured as |
|---|---|---|---|
| Spin Count | Most full turns in 15 seconds | 1–2 | Net rotation, to 0.01 turn |
| Ten Feet | Throw it exactly 10 feet, best of three | 1–2 | Floor distance, release to rest |
| Put It Back | Move it away, then return it to its spot from memory | 1–2 | Position error, to 0.01 mm |
| Freeze | Hold still for 10 seconds | 1–2 | RMS drift, to 0.01 mm |
| Perfect Circle | Draw the roundest circle in the air | 1–2 | RMS distance from the best-fit circle |
| Quick Draw | Move first when the light comes on, first to three | 2 | Time to travel 5 cm |
| Shadow | Copy the leader's every move, then swap | 2 | Mean distance off |
| Mind the Gap | Set the objects an exact distance apart by eye | 2 | Centre-to-centre error |

Good to know:

- Every game scores each mocap frame using Motive's timestamps, not the screen's
  refresh. (Streams older than NatNet 4.1 use arrival time.)
- Distances are between rigid body pivot points, so place pivots with care for
  Mind the Gap.
- In Ten Feet, release is found to about one frame. At 120 Hz that is roughly an inch
  of a 10 foot throw, and less at higher rates.
- Quick Draw times include your display's delay. It is the same for both players, so
  the gap between them is fair, but the reaction times read slightly long.
- Throw something that can take a landing.

## Code

- `play.py`: web server and command line
- `server/natnet.py`: NatNet client (bitstream 3.0 and later)
- `server/simulator.py`: stand-in for Motive that sends real NatNet packets
- `web/games.js`: rules and scoring, one class per game
- `web/views.js`: drawing, one function per game
- `web/bots.js`: autoplay for the simulator

To add a game, write a class in `games.js`, add it to `GAMES`, and add a view and a
bot under the same `id`.

```bash
python3 -m unittest discover tests
```

```bash
node --test "tests/*.test.mjs"
```
