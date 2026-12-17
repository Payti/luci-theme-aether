#!/bin/sh
# Build this project's LuCI package with an existing OpenWrt SDK; result in dist/.
set -e
P=$(cd "$(dirname "$0")" && pwd)
NAME=$(basename "$P")
SDK=${SDK:-$HOME/projects/luci-theme-inset/sdk}
LINK=$SDK/package/$NAME

# file modes go into the package as they are, so normalise them first
find "$P/$NAME" -type d -exec chmod 755 {} +
find "$P/$NAME" -type f -exec chmod 644 {} +
for d in etc/init.d etc/uci-defaults; do
	[ ! -d "$P/$NAME/root/$d" ] || chmod 755 "$P/$NAME/root/$d"/*
done

# copied, not linked: the package records where it was built from
rm -rf "$LINK"
cp -r "$P/$NAME" "$LINK"
trap 'rm -rf "$LINK"' EXIT
rm -f "$SDK"/bin/packages/*/base/"$NAME"-*.apk
make -C "$SDK" "package/$NAME/clean" "package/$NAME/compile" "CONFIG_PACKAGE_$NAME=m" V=s > "$P/build.log" 2>&1
mkdir -p "$P/dist"
rm -f "$P"/dist/*.apk
cp "$SDK"/bin/packages/*/base/"$NAME"-*.apk "$P/dist/"

# refuse a package with anything the web server could not read
if "$SDK/staging_dir/host/bin/apk" adbdump "$P"/dist/*.apk | grep -E 'mode: 0' | grep -vE 'mode: 0(644|755)'; then
	echo "bad file mode in package" >&2
	exit 1
fi
(cd "$P/dist" && sha256sum *.apk | tee sha256sums)
