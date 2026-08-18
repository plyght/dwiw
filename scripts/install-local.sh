#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
binary="$root/dist/dwiw"

if [ ! -x "$binary" ]; then
	echo "install-local: $binary not found; run 'bun run build' first" >&2
	exit 1
fi

prefix=${DWIW_PREFIX:-"$HOME/.local/bin"}
mkdir -p "$prefix"
cp "$binary" "$prefix/dwiw.tmp.$$"
chmod 755 "$prefix/dwiw.tmp.$$"
mv -f "$prefix/dwiw.tmp.$$" "$prefix/dwiw"

echo "installed $prefix/dwiw"

case ":${PATH}:" in
*":$prefix:"*) ;;
*)
	echo
	echo "$prefix is not on your PATH. Add it:"
	echo "  fish:      fish_add_path $prefix"
	echo "  bash/zsh:  export PATH=\"$prefix:\$PATH\""
	;;
esac
