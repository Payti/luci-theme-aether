# luci-theme-aether

Dark sidebar theme for LuCI on OpenWrt 25.12, with live, animated pages. Every
value shown is read from the router.

![Overview page with live network map, ports, Wi-Fi signal and speed gauge](screenshots/aether-overview.gif)

<details open>
<summary>Realtime graphs</summary>

![Bandwidth](screenshots/aether-bandwidth.gif)

![Wireless, with the suggested channel](screenshots/aether-wireless.gif)

![Temperature](screenshots/aether-temperature.gif)

</details>

Recorded with demo data. The real pages run smoother than these GIFs.

## What it changes

- **Overview**: summary cards, ports with link details on hover, Wi-Fi signal
  and airtime, a clickable network map, internet speed gauge, temperatures.
- **Status > Realtime Graphs**: load, bandwidth, wireless (with a suggested
  2.4 GHz channel), connections and temperature as moving ribbon graphs.
- **System > Scheduled Tasks**: add, change, pause and remove cron jobs in plain
  words. The crontab can still be edited as text.
- Every other page is stock LuCI, restyled. Ctrl+K jumps to any page.

Only the Scheduled Tasks page writes anything (`/etc/crontabs/root`), and only
when you use it. With another theme active, the stock pages load instead.

See the [changelog](CHANGELOG.md) for what each version added.

## Install

Download the `.apk` from the Releases page, then:

    scp -O luci-theme-aether-*.apk root@192.168.1.1:/tmp/
    ssh root@192.168.1.1 'apk add --allow-untrusted /tmp/luci-theme-aether-*.apk'

Installing only registers the theme. Select it under System > System >
Language and Style, or:

    uci set luci.main.mediaurlbase=/luci-static/aether && uci commit luci

Then log out, log in again and reload with Ctrl+Shift+R. To go back, set it to
`/luci-static/bootstrap`. Removing the package does that by itself.

## Build

Needs an OpenWrt 25.12 SDK with the LuCI feed installed. The package lands in
`dist/`.

    SDK=/path/to/sdk ./build.sh

## Tested on

GL.iNet Flint 2 (GL-MT6000), OpenWrt 25.12.6. The package is `noarch`, but no
other router has been tried.

## License

Apache-2.0. `base.css` and `mobile.css` come from luci-theme-bootstrap,
Copyright (C) 2008-2014 The LuCI Team. Aether's own rules are in `aether.css`.
