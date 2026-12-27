# Homelab Dashboard

A 1280 × 800 touch dashboard for Home Assistant. The panel combines an alarm
keypad, door and motion status, transit departures, weather and an idle clock.
It runs in a browser or in the included Android launcher.

## Try the demo

Open `index.html#demo` in a browser. The demo uses fictional stations, simulated
devices and a mock PIN of `1234`. No Home Assistant connection is needed.
Tap **Demo** to simulate a door opening, a transit disruption or a lost connection.

## Configure a private installation

Keep the sample files unchanged. Create a local copy for your own entity IDs.

```sh
mkdir -p private
cp js/config.js private/config.js
```

Both deployment methods use `private/config.js` when present. Git ignores
`private/`, but the chosen config becomes part of the deployed web files
or APK. Keep tokens, PINs and API keys out of both copies. Keep personalized
builds private.

Map the alarm and door contact first. Match the door to the contact monitored
by the alarm. Set unused optional entities to `null` and unused lists to
`[]`. The entrance tile can also map motion, battery and doorbell entities
from the signed-in account. For ring events, use an input button pressed by
a Home Assistant automation.

### Restore a private installation

Keep an encrypted backup of `private/` or your private recovery script outside
the repository. Git ignores `private/`, `.envrc`, `.envrc.*` and `.direnv/`.

If you backed up the dashboard's Bash recovery profile, skip the manual copy
above. Review the script, then run it from a clean checkout with Node.js installed.

```sh
bash /path/to/backup/.envrc
```

The profile recreates `private/config.js`, `private/metro.yaml` and
`private/presence.mjs`. It stops if an existing file differs. Restore Home
Assistant, its secrets and any Android signing keys separately. Deploy the
dashboard using one of the methods below and sign in again.

### Browser

Leave `haUrl` empty. Run the following from the repository root with a mounted
Home Assistant configuration directory.

```sh
./stage.sh /path/to/ha-config
```

The script creates `www/homelab/` and refuses to replace an existing directory.
Open `/local/homelab/index.html` on your Home Assistant HTTPS origin. Pair with
a dedicated non-admin account. The browser stores its access token locally.
Revoke it before retiring the display.

### Android

Set `haUrl` in the private copy to your Home Assistant HTTPS origin without a
trailing slash. The app uses a loopback callback for sign-in. Hold two fingers
on the display for 1.5 seconds to open the reload and settings menu.

Sign-in is stored separately for each HTTPS origin. When upgrading from a
build that stored a token without its server address, sign in once more.

On the frame, Arm selects Away when available. Otherwise it selects the
only configured mode or shows a picker. Set `armModes` to `[]` to hide Arm.
Home Assistant decides whether arming requires a PIN. The panel waits for
an alarm state change before confirming a command. If confirmation times
out, check the alarm state before trying again.

The build targets ARMv7 and uses GeckoView. The debug build was tested with
JDK 21, Gradle 9.5.1, Android SDK 36 and Build Tools 36.1.0.

```sh
gradle -p frame assembleDebug
```

Find the APK under `frame/build/outputs/apk/debug/`. Release builds require
your own signing setup.

If Android kills the web process or it crashes, the launcher reopens the
dashboard. Repeated failures back off from one to 30 seconds. Recovery clears
unfinished keypad input and does not retry commands.

To check a blank screen, connect ADB and run
`adb logcat -v time -s PanelActivity`. The launcher logs crashes, kills,
memory warnings and a memory sample after one minute and every five minutes
thereafter. Compare `tabPssKB` for the same renderer PID with `availableKB`
for the frame. Capture the log before rebooting. On the 1 GiB display, a
renderer sample at or above 256 MiB prompts Gecko to reclaim memory. The
log records `requestedGeckoTrim=true`. Check subsequent samples to see
whether memory fell. The request keeps the active page and keypad open.

## Optional Home Assistant examples

- **Transit** — `ha/metro.example.yaml` is a package for three PRIM feeds.
  Supply `prim_api_key` and the six URL keys referenced by `!secret` in Home
  Assistant's own `secrets.yaml`. Use stop-monitoring URLs for departures and
  line-report URLs for traffic. Match the sample sensor IDs and destination
  patterns in your private config. The Android app can request an extra
  refresh for the line marked `refreshOnDisruption` if predictions run out.
- **Presence** — `ha/presence.mjs` builds example Alarmo automation definitions.
  It does not install them. Adapt the example entities and network checks in
  a private copy. The arrival builder returns a definition containing the
  supplied credential. Keep that output on your Home Assistant host.
  Test with simulated entities first. A tracker can be late or report the
  wrong presence state.

## Offline tests

Always run the full test suite before committing. Try the affected flows in
the demo, including edge cases such as unavailable sensors or a lost connection.
Look for gaps in coverage and add regression tests for bugs. Report unexpected
behavior with steps to reproduce it, what you expected and what happened.
Note anything you couldn't verify and suggest alternatives when useful.

Use Node.js with its built-in test runner and Python 3 with Jinja2 installed.

```sh
node --test *.test.cjs
python3 -m unittest discover -s ha
```
