# Changelog

0.5.0-r2 is the first public release. The versions before it were development
builds, all from 17 December 2026.

## 0.6.3

- Network map grouped by radio, wired ports beside the router; the uplink
  port shows only the gateway. By graysky2 (#6).
- Standard LuCI package layout; translations now ship as separate
  luci-i18n-aether-es and luci-i18n-aether-zh-cn packages, with a new
  Simplified Chinese translation; long values no longer overflow cards.
  By ntbowen (#1).
- Overview: the stock Wireless, Network and DHCP Leases blocks are folded into
  the network map. Click a radio for channel, noise, power and hardware; an
  SSID for security, BSSID and its devices; a client for rates (width, MCS,
  streams), IPv6 and how its address is assigned; the Internet box for IPv6
  address and prefix; the router for lease totals and leases not on the map.
- Reserved addresses get a pin on the map, and a client with a plain lease has
  a Reserve button (saved with Save & Apply, like LuCI's lease table).
- "+N more" under a port opens that port's full device list.

## 0.6.2

- Scheduled Tasks: lines the page cannot read (PATH=, a 7 for Sunday) are now
  listed instead of hidden, since crond may still run them. By graysky2 (#4).
- Connections: a host named constructor or __proto__ no longer breaks the
  Most connections list. By graysky2 (#3).
- Wi-Fi tile: client dots are colored by band; the zones already show signal.
  By graysky2 (#7).
- Feed: release apks missing from sha256sums are refused. By graysky2 (#2).
- README: check sha256sums before a manual install. By graysky2 (#5).

## 0.6.1

- Connections: Addresses view now shows IP addresses; names only in Names view.
  Reported by otnert.

## 0.6.0

- Overview tiles can be moved and hidden. The Edit layout button in the top bar
  turns it on: drag a tile by its name, or use its arrows. Rows fill the page
  in any order. Each browser keeps its own layout, and Reset brings back the
  default.

## 0.5.3

- Network map: a device's details now link to LuCI's DHCP page, where it can be
  given a fixed address and a name.

## 0.5.2

- Wi-Fi signal tile: device names move aside for each other instead of
  overlapping.
- Overview: the speed gauge and details stay in view while you scroll past a
  tall network map.
- Realtime Graphs > Wireless: one device card per radio, with the count for each
  Wi-Fi name listed in it.
- Realtime Graphs: Pause holds the graph still. Before, it kept stepping with
  each new reading. It no longer pauses the Overview's animations as well.
- Ports: the lights follow the common layout. Green is link and blinks with
  traffic, orange is lit from gigabit up.

## 0.5.1

- Light mode. The button beside Quick jump switches between dark and light, and
  each browser remembers its own choice. Dark is still the default.
- The theme's own text can be translated. Spanish is included and shows when
  LuCI is in Spanish.
- Wi-Fi signal tile: one line per radio, so a router with several Wi-Fi names no
  longer repeats the same channel. Airtime on Realtime Graphs > Wireless is also
  shown once per radio.

## 0.5.0-r2

- First public release. Same features as 0.5.0, with the package's maintainer
  and project links filled in.

## 0.5.0

- Scheduled Tasks helper: add, change, pause and remove cron jobs in plain
  words, with the crontab still editable as text.

## 0.4.2

- Suggested channel on Realtime Graphs > Wireless.
- Info notes that explain signal, airtime, channels and radar (DFS).

## 0.4.1

- Temperature page reduced to a single graph with each sensor's name, low and
  high.

## 0.4.0

- All five Realtime Graphs pages rebuilt as moving ribbon graphs.
- Celsius/Fahrenheit switch and plain sensor names.
- Animated ports on the Overview.

## 0.3.1

- Internet details and speed gauge combined into one tile.
- Wi-Fi signal tile added.

## 0.3.0

- Network map showing each device, with click to inspect.
- Arc speed gauge.

## 0.2.1

- Fixed file permissions that stopped the stylesheet from loading in 0.2.0.

## 0.2.0

- WAN graph redrawn as ribbons on a fixed scale.
- Traffic dots also run when the desktop asks for reduced motion, with a Pause
  button to stop them.

## 0.1.1

- Fixed missing traffic dots and CPU temperature.

## 0.1.0

- First build: every LuCI page restyled, with a live Overview and traffic map.
