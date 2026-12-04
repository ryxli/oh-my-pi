#!/bin/sh
# Install the dev `omp` wrapper into Bun's global bin directory.
#
# In setup (--register), register the dev package with Bun before installing
# the wrapper. The wrapper avoids the preload issue with Bun's source launcher.
#
# We resolve Bun's global bin path defensively because `bun pm -g bin` aborts
# (`No package.json was found for directory "$HOME/.bun/install/global"`) on
# fresh hosts where the global install has not been initialized. Falling
# through that error would expand `$(bun pm -g bin)/omp` to `/omp` and try to
# write under `/` — see https://github.com/can1357/oh-my-pi/issues/3701.
set -e

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
package_dir=$repo_root/packages/coding-agent
target=$package_dir/scripts/omp

if [ ! -x "$target" ]; then
	echo "link-omp: target wrapper not found or not executable: $target" >&2
	exit 1
fi

resolve_global_bin() {
	bun_bin=$(bun pm -g bin 2>/dev/null || true)
	printf '%s\n' "${bun_bin:-${BUN_INSTALL_BIN:-${BUN_INSTALL:-$HOME/.bun}/bin}}"
}

global_bin=$(resolve_global_bin)
link=$global_bin/omp
if [ "${1:-}" = --register ] && [ ! -e "$link" ] && [ ! -L "$link" ]; then
	bun --cwd="$package_dir" link
	global_bin=$(resolve_global_bin)
	link=$global_bin/omp
fi
if [ -L "$link" ] && [ "$link" -ef "$target" ]; then
	echo "link-omp: already linked $link -> $target"
	exit 0
fi

if [ -L "$link" ] && [ "$link" -ef "$package_dir/src/cli.ts" ]; then
	ln -sfn "$target" "$link"
elif [ -e "$link" ] || [ -L "$link" ]; then
	echo "link-omp: refusing to replace $link" >&2
	exit 1
else
	mkdir -p "$global_bin"
	ln -sn "$target" "$link"
fi
echo "link-omp: linked $link -> $target"
