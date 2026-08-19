#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"

tag=${1:-}
package_version=$(bun -e 'console.log((await import("./package.json")).default.version)')
if [ -z "$tag" ]; then
	echo "usage: bun run release v$package_version" >&2
	exit 1
fi
if [ "$tag" != "v$package_version" ]; then
	echo "release: tag $tag does not match package.json version $package_version" >&2
	exit 1
fi

if ! command -v gh >/dev/null 2>&1; then
	echo "release: the GitHub CLI (gh) is required" >&2
	exit 1
fi

bun run build:all

targets="darwin-arm64 darwin-x64 linux-x64"
rm -rf dist/release
mkdir -p dist/release

for target in $targets; do
	binary="dist/dwiw-$target"
	[ -x "$binary" ] || {
		echo "release: missing $binary" >&2
		exit 1
	}
	staging="dist/release/$target"
	mkdir -p "$staging"
	cp "$binary" "$staging/dwiw"
	chmod 755 "$staging/dwiw"
	tar -czf "dist/release/dwiw-$tag-$target.tar.gz" -C "$staging" dwiw
	rm -rf "$staging"
done

(cd dist/release && shasum -a 256 ./*.tar.gz >SHA256SUMS.txt)

echo
echo "built artifacts in dist/release:"
ls -1 dist/release

if [ "${DWIW_PUBLISH:-0}" != "1" ]; then
	echo
	echo "dry run. to publish, review the artifacts and then run:"
	echo "  gh release create $tag dist/release/*.tar.gz dist/release/SHA256SUMS.txt \\"
	echo "    --title $tag --generate-notes"
	exit 0
fi

gh release create "$tag" dist/release/*.tar.gz dist/release/SHA256SUMS.txt \
	--title "$tag" --generate-notes
