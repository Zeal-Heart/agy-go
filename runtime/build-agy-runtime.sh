#!/usr/bin/env bash
# Builds the bundled Antigravity + AGY Go Linux runtime for Android (Ubuntu 24.04 Base +
# Node.js + Antigravity CLI + @agy-go/agy-dsh-bridge, run through Termux proot).
#
# Usage:
#   bash runtime/build-agy-runtime.sh --abi arm64-v8a
#   RUNTIME_LAYERS=1 bash runtime/build-agy-runtime.sh --abi arm64-v8a
#   RUNTIME_OUT=/path bash runtime/build-agy-runtime.sh --abi arm64-v8a
set -euo pipefail

HERE="$(CDPATH= cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(CDPATH= cd "$HERE/.." && pwd)"
CACHE="$HERE/.cache"
WORK="$HERE/.work-agy"
OUT="${RUNTIME_OUT:-$HERE/out}"
RUNTIME_LAYERS="${RUNTIME_LAYERS:-1}"
BASE_LAYER_CACHE="${BASE_LAYER_CACHE:-$CACHE/base-layers}"
PY=(python3 -I "$HERE/lib/rtbuild.py")

RUNTIME_REVISION="${RUNTIME_REVISION:-agy-r1}"
NODE_VERSION="${NODE_VERSION:-24.22.1}"
UBUNTU_VERSION="${UBUNTU_VERSION:-24.04.5}"
PROOT_VERSION="${PROOT_VERSION:-5.1.107.102}"
TALLOC_VERSION="${TALLOC_VERSION:-2.5.0}"
SHMEM_VERSION="${SHMEM_VERSION:-0.7}"
UBUNTU_EXTRA="${UBUNTU_EXTRA:-tzdata ca-certificates git}"
PYTHON_VERSION="${PYTHON_VERSION:-3.12.15}"
PBS_RELEASE="${PBS_RELEASE:-20261021}"
COMPRESS="${COMPRESS:-xz}"
XZ_PRESET="${XZ_PRESET:-6}"
XZ_THREADS="${XZ_THREADS:-4}"
SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-1767225600}"

UBUNTU_MIRROR="${UBUNTU_MIRROR:-https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release}"
NODE_MIRROR="${NODE_MIRROR:-https://nodejs.org/dist}"
TERMUX_REPO="${TERMUX_REPO:-https://packages.termux.dev/apt/termux-main}"
UBUNTU_ARCHIVE_AMD64="${UBUNTU_ARCHIVE_AMD64:-https://archive.ubuntu.com/ubuntu}"
UBUNTU_ARCHIVE_ARM64="${UBUNTU_ARCHIVE_ARM64:-https://ports.ubuntu.com/ubuntu-ports}"
UBUNTU_DEB_FALLBACK="${UBUNTU_DEB_FALLBACK:-https://launchpad.net/ubuntu/+archive/primary/+files}"
PBS_OFFICIAL="${PBS_OFFICIAL:-https://github.com/astral-sh/python-build-standalone/releases/download}"
AGY_MANIFEST_BASE="${AGY_MANIFEST_BASE:-https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests}"

declare -A PIN=(
  [ubuntu-base-24.04.5-base-arm64.tar.gz]=a91d5a93010193712d346d761372b7c9db6dfcf093893161c64ca107f05914f2
  [ubuntu-base-24.04.5-base-amd64.tar.gz]=e77b6f10c2590cef872b33ee9f635a0e3fd1f57fb074c0e52b5c7f56147a0c86
  [node-v24.22.1-linux-arm64.tar.xz]=dbabf7a1cbf947e6059ffad2c27b80041db97dea1e553b62afdee7f13fca336e
  [node-v24.22.1-linux-x64.tar.xz]=6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6
  [proot_5.1.107.102_aarch64.deb]=10a394b585c2fc2b2c8502544f4e5f1be581dc8bfff79e8ba62f16207423e030
  [proot_5.1.107.102_x86_64.deb]=2497064226c15971be8131c7facead94a06c225347796326a383c832dca57758
  [libtalloc_2.5.0_aarch64.deb]=556591f43bb773ad8777e1a29522640866a55f95dab71914418b94a8c58ad5a7
  [libtalloc_2.5.0_x86_64.deb]=b8c6d95f20075dc1f9ec6573575b2444e8d526e48e0d8d6d5cf4e071e6e06530
  [libandroid-shmem_0.7_aarch64.deb]=0da3a24d558b93c92bcf8d611e0826a99ff96e396b148e6cdf33b47c47c57ff6
  [libandroid-shmem_0.7_x86_64.deb]=ffa9e4c87467b158b148d0ff92dda796aa038276c2075af3269cdcdb06f25797
  [cpython-3.12.15+20261021-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz]=b4567aa5a11f51b540c4dfd9e082ebf23e554f8ac17b85caa6cea23e83693394
  [cpython-3.12.15+20261021-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz]=6d7521138fd33afddc1ccd08abb007d9a2829e38117c2576f9efdc0ec73ce772
  [proot-v5.1.107.102.zip]=30d12a6e2cc4147123756ff58edea262d3083bbc238c12d0ab9b39e3d1c40852
)

log() { printf '\033[1;34m[agy-runtime %s]\033[0m %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
die() { printf '\033[1;31m[agy-runtime] error:\033[0m %s\n' "$*" >&2; exit 1; }
sha256() { sha256sum "$1" | cut -d' ' -f1; }

for tool in curl sha256sum sha512sum python3 tar xz; do
  command -v "$tool" >/dev/null || die "missing host tool: $tool"
done

fetch() {
  local url="$1" dest="$2" expected="${3:-}"
  mkdir -p "$(dirname "$dest")"
  if [[ -f "$dest" && -n "$expected" && "$(sha256 "$dest")" == "$expected" ]]; then
    return 0
  fi
  log "downloading $url"
  curl -fsSL --retry 4 --retry-delay 2 -o "$dest.tmp" "$url"
  if [[ -n "$expected" ]]; then
    local got
    got="$(sha256 "$dest.tmp")"
    [[ "$got" == "$expected" ]] || { rm -f "$dest.tmp"; die "sha256 mismatch for $url ($got != $expected)"; }
  fi
  mv "$dest.tmp" "$dest"
}

fetch_agy_cli() {  # $1 = abi, $2 = work dir -> prints version on stdout, extracts opt-agy-dir
  local abi="$1" work="$2" dest_dir="$3"
  local manifest_name="linux_arm64.json"
  if [[ "$abi" == "x86_64" ]]; then
    manifest_name="linux_amd64.json"
  fi
  local meta_file="$CACHE/agy/manifest-$abi.json"
  mkdir -p "$CACHE/agy" "$dest_dir"
  if curl -fsSL "$AGY_MANIFEST_BASE/$manifest_name" -o "$meta_file.tmp" 2>/dev/null; then
    mv "$meta_file.tmp" "$meta_file"
  elif [[ ! -f "$meta_file" ]]; then
    if [[ "$abi" == "x86_64" ]]; then
      log "no official linux_amd64 CLI manifest found; staging bridge-only x86_64 runtime"
      printf '0.0.0-bridge'
      return 0
    fi
    die "failed to fetch $AGY_MANIFEST_BASE/$manifest_name"
  fi

  local agy_ver agy_url agy_sha512 tarball
  read -r agy_ver agy_url agy_sha512 < <(python3 -I - "$meta_file" <<'PYEOF'
import json, sys
m = json.load(open(sys.argv[1]))
print(m.get("version", "0.0.0"), m.get("tarballUrl", m.get("url", "")), m.get("sha512", ""))
PYEOF
)
  [[ -n "$agy_url" ]] || die "Antigravity manifest $meta_file missing tarballUrl"
  tarball="$CACHE/agy/cli-$abi-$agy_ver.tar.gz"
  if [[ ! -f "$tarball" ]]; then
    log "downloading Antigravity CLI v$agy_ver ($abi)"
    curl -fsSL --retry 4 -o "$tarball.tmp" "$agy_url"
    if [[ -n "$agy_sha512" ]]; then
      local got512
      got512="$(sha512sum "$tarball.tmp" | cut -d' ' -f1)"
      [[ "${got512,,}" == "${agy_sha512,,}" ]] || { rm -f "$tarball.tmp"; die "sha512 mismatch for $agy_url"; }
    fi
    mv "$tarball.tmp" "$tarball"
  fi

  rm -rf "$work/agy-extract"
  mkdir -p "$work/agy-extract"
  tar -xzf "$tarball" -C "$work/agy-extract"
  local agy_bin
  agy_bin="$(find "$work/agy-extract" -type f \( -name 'agy' -o -name 'antigravity' \) | head -n 1)"
  [[ -n "$agy_bin" ]] || die "could not locate agy executable inside $tarball"
  cp -a "$(dirname "$agy_bin")"/. "$dest_dir/"
  if [[ ! -f "$dest_dir/agy" && -f "$dest_dir/antigravity" ]]; then
    mv "$dest_dir/antigravity" "$dest_dir/agy"
  fi
  chmod 0755 "$dest_dir/agy"
  printf '%s' "$agy_ver"
}

resolve_ubuntu_base() {
  local uarch="$1"
  local name="ubuntu-base-$UBUNTU_VERSION-base-$uarch.tar.gz"
  local file="$CACHE/ubuntu/$name"
  fetch "$UBUNTU_MIRROR/$name" "$file" "${PIN[$name]:-}"
  printf '%s' "$file"
}

resolve_node_dist() {
  local narch="$1"
  local name="node-v$NODE_VERSION-linux-$narch.tar.xz"
  local file="$CACHE/node/$name"
  fetch "$NODE_MIRROR/v$NODE_VERSION/$name" "$file" "${PIN[$name]:-}"
  printf '%s' "$file"
}

resolve_python_dist() {
  local tarch="$1"
  local name="cpython-$PYTHON_VERSION+$PBS_RELEASE-$tarch-unknown-linux-gnu-install_only_stripped.tar.gz"
  local file="$CACHE/python/$name"
  fetch "$PBS_OFFICIAL/$PBS_RELEASE/${name//+/%2B}" "$file" "${PIN[$name]:-}"
  printf '%s' "$file"
}

resolve_termux_deb() {
  local pkg="$1" ver="$2" tarch="$3"
  local idx="$CACHE/termux/Packages-$tarch"
  mkdir -p "$CACHE/termux"
  if [[ ! -f "$idx" ]]; then
    curl -fsSL "$TERMUX_REPO/dists/stable/main/binary-$tarch/Packages" -o "$idx.tmp"
    mv "$idx.tmp" "$idx"
  fi
  local rel sha
  read -r rel sha < <(python3 -I - "$idx" "$pkg" "$ver" <<'PYEOF'
import sys
idx_path, pkg, ver = sys.argv[1:4]
cur = {}
with open(idx_path, encoding="utf-8", errors="ignore") as fh:
    for line in fh:
        line = line.rstrip("\n")
        if not line:
            if cur.get("Package") == pkg and (not ver or cur.get("Version", "").startswith(ver)):
                print(cur["Filename"], cur["SHA256"])
                sys.exit(0)
            cur = {}
        elif ": " in line:
            k, v = line.split(": ", 1)
            cur[k] = v
sys.exit(1)
PYEOF
)
  local out_deb="$CACHE/termux/$(basename "$rel")"
  fetch "$TERMUX_REPO/$rel" "$out_deb" "$sha"
  printf '%s' "$out_deb"
}

resolve_extra_debs() {
  local uarch="$1"
  local mirror="$UBUNTU_ARCHIVE_ARM64"
  [[ "$uarch" == "amd64" ]] && mirror="$UBUNTU_ARCHIVE_AMD64"
  local idx="$CACHE/ubuntu/Packages-noble-$uarch.gz"
  mkdir -p "$CACHE/ubuntu"
  if [[ ! -f "$idx" ]]; then
    curl -fsSL "$mirror/dists/noble/main/binary-$uarch/Packages.gz" -o "$idx.tmp"
    mv "$idx.tmp" "$idx"
  fi
  python3 -I - "$idx" "$mirror" "$CACHE/ubuntu/debs" "$UBUNTU_EXTRA" <<'PYEOF'
import gzip, hashlib, os, sys, urllib.request
idx_gz, mirror, deb_dir, extra_str = sys.argv[1:5]
wanted = set(extra_str.split())
pkgs = {}
cur = {}
with gzip.open(idx_gz, "rt", encoding="utf-8", errors="ignore") as fh:
    for line in fh:
        line = line.rstrip("\n")
        if not line:
            if "Package" in cur:
                pkgs[cur["Package"]] = cur
            cur = {}
        elif ": " in line:
            k, v = line.split(": ", 1)
            cur[k] = v
os.makedirs(deb_dir, exist_ok=True)
for name in sorted(wanted):
    info = pkgs.get(name)
    if not info:
        continue
    rel = info["Filename"]
    sha = info["SHA256"]
    dest = os.path.join(deb_dir, os.path.basename(rel))
    if not (os.path.isfile(dest) and hashlib.sha256(open(dest, "rb").read()).hexdigest() == sha):
        urllib.request.urlretrieve(f"{mirror}/{rel}", dest + ".tmp")
        if hashlib.sha256(open(dest + ".tmp", "rb").read()).hexdigest() != sha:
            raise SystemExit(f"sha256 mismatch for {rel}")
        os.replace(dest + ".tmp", dest)
    print(dest)
PYEOF
}

build_abi() {
  local abi="$1" ubuntu_arch node_arch termux_arch elf_name
  case "$abi" in
    arm64-v8a) ubuntu_arch=arm64; node_arch=arm64; termux_arch=aarch64; elf_name="ARM aarch64" ;;
    x86_64)    ubuntu_arch=amd64; node_arch=x64;   termux_arch=x86_64;  elf_name="x86-64" ;;
    *) die "unknown ABI $abi (use arm64-v8a or x86_64)" ;;
  esac

  log "=== building AGY Go runtime ($abi) ==="
  local work="$WORK/$abi" out="$OUT/$abi"
  local assets="$out/assets/runtime" jni="$out/jniLibs/$abi"
  rm -rf "$work" "$out"
  mkdir -p "$work" "$assets/licenses" "$jni"

  local base node python proot_deb talloc_deb shmem_deb proot_src
  base="$(resolve_ubuntu_base "$ubuntu_arch")"
  node="$(resolve_node_dist "$node_arch")"
  python="$(resolve_python_dist "$termux_arch")"
  mapfile -t extra_debs < <(resolve_extra_debs "$ubuntu_arch")
  proot_deb="$(resolve_termux_deb proot "$PROOT_VERSION" "$termux_arch")"
  talloc_deb="$(resolve_termux_deb libtalloc "$TALLOC_VERSION" "$termux_arch")"
  shmem_deb="$(resolve_termux_deb libandroid-shmem "$SHMEM_VERSION" "$termux_arch")"
  proot_src="$CACHE/termux/proot-v$PROOT_VERSION.zip"
  fetch "https://github.com/termux/proot/archive/v$PROOT_VERSION.zip" "$proot_src" "${PIN[proot-v$PROOT_VERSION.zip]}"

  # Stage Termux jniLibs (matching DshProcess / RuntimeManifest contract)
  local debx="$work/debs"
  for d in "$proot_deb" "$talloc_deb" "$shmem_deb"; do "${PY[@]}" deb-extract "$d" "$debx"; done
  local tprefix="$debx/data/data/com.termux/files/usr"
  cp "$tprefix/bin/proot"                  "$jni/libproot.so"
  cp "$tprefix/libexec/proot/loader"       "$jni/libproot-loader.so"
  cp "$tprefix/lib/libtalloc.so.$TALLOC_VERSION" "$jni/libtalloc.so"
  cp "$tprefix/lib/libandroid-shmem.so"    "$jni/libandroid-shmem.so"
  local orig_proot orig_talloc
  orig_proot="$(sha256 "$jni/libproot.so")"
  orig_talloc="$(sha256 "$jni/libtalloc.so")"
  "${PY[@]}" patch-dynstr "$jni/libproot.so" libtalloc.so.2 libtalloc.so >&2
  "${PY[@]}" patch-dynstr "$jni/libtalloc.so" libtalloc.so.2 libtalloc.so >&2
  chmod 0755 "$jni"/*.so
  "${PY[@]}" elf-info "$jni"/*.so > "$work/jni-elf.json"

  python3 -I - "$jni" "$work/jni-elf.json" "$work/jnilibs.json" "$PROOT_VERSION" "$(basename "$proot_deb")" "$orig_proot" "$TALLOC_VERSION" "$(basename "$talloc_deb")" "$orig_talloc" "$SHMEM_VERSION" "$(basename "$shmem_deb")" <<'PYEOF'
import hashlib, json, os, sys
jni, elf, out, pver, pdeb, porig, tver, tdeb, torig, sver, sdeb = sys.argv[1:12]
info = json.load(open(elf))
src = {
  "libproot.so": ("proot", pver, pdeb, "usr/bin/proot", "DT_NEEDED libtalloc.so.2 -> libtalloc.so", porig),
  "libproot-loader.so": ("proot", pver, pdeb, "usr/libexec/proot/loader", None, None),
  "libtalloc.so": ("libtalloc", tver, tdeb, f"usr/lib/libtalloc.so.{tver}", "DT_SONAME libtalloc.so.2 -> libtalloc.so", torig),
  "libandroid-shmem.so": ("libandroid-shmem", sver, sdeb, "usr/lib/libandroid-shmem.so", None, None),
}
res = {}
for name, (pkg, ver, deb, inner, patch, orig) in src.items():
    path = os.path.join(jni, name)
    e = info[path]
    res[name] = {
        "sha256": hashlib.sha256(open(path, "rb").read()).hexdigest(),
        "bytes": os.path.getsize(path),
        "source": f"termux-main {pkg} {ver} ({deb}:/data/data/com.termux/files/{inner})",
        "patch": patch, "originalSha256": orig,
        "machine": e["machine"], "type": e["type"], "needed": e.get("needed"),
        "soname": e.get("soname"), "minLoadAlign": e["minLoadAlign"],
    }
json.dump(res, open(out, "w"), indent=2)
PYEOF

  python3 -I - "$proot_src" "$assets/licenses/proot-COPYING.txt" <<'PYEOF'
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
name = next(n for n in z.namelist() if n.endswith("/COPYING") and n.count("/") == 1)
open(sys.argv[2], "wb").write(z.read(name))
PYEOF
  cp "$debx/data/data/com.termux/files/usr/share/doc/libandroid-shmem/copyright" "$assets/licenses/libandroid-shmem-copyright.txt"
  sed -n '1,/\*\//p' "$tprefix/include/talloc.h" > "$assets/licenses/libtalloc-notice.txt"

  # Stage Antigravity CLI + @agy-go/agy-dsh-bridge
  local agy_stage="$work/opt-agy"
  local agy_version
  agy_version="$(fetch_agy_cli "$abi" "$work" "$agy_stage")"
  log "staged Antigravity CLI v$agy_version ($abi)"

  local bridge_stage="$work/agy-dsh-bridge"
  rm -rf "$bridge_stage" && mkdir -p "$bridge_stage"
  cp -a "$REPO_ROOT/packages/agy-dsh-bridge/package.json" "$bridge_stage/"
  cp -a "$REPO_ROOT/packages/agy-dsh-bridge/lib" "$bridge_stage/"
  cp -a "$REPO_ROOT/packages/agy-dsh-bridge/bin" "$bridge_stage/"
  chmod 0755 "$bridge_stage/bin/"*.mjs

  # Empty placeholder dsh prefix so rtbuild base structure works cleanly while AGY replaces DSH
  local empty_dsh="$work/empty-dsh"
  mkdir -p "$empty_dsh"

  local bridge_version
  bridge_version="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$bridge_stage/package.json")"
  local runtime_version="${RUNTIME_REVISION}-agy${agy_version}-node${NODE_VERSION}-ubuntu${UBUNTU_VERSION}"
  local runtime_info
  runtime_info="$(printf '{"runtimeVersion":"%s","abi":"%s","dshVersion":"agy-%s","nodeVersion":"%s","pnpmVersion":"","ubuntuVersion":"%s","prootVersion":"%s","dshPatches":[],"dshGoBridge":"%s"}' \
    "$runtime_version" "$abi" "$agy_version" "$NODE_VERSION" "$UBUNTU_VERSION" "$PROOT_VERSION" "$bridge_version")"

  # Assemble deterministic rootfs + schema-2 layer split using rtbuild helpers, replacing dsh with agy-dsh-bridge + agy
  python3 - "$HERE/lib" "$abi" "$base" "$node" "$python" "$agy_stage" "$bridge_stage" "$assets" "$BASE_LAYER_CACHE" "$out/build-report.json" "$work/jnilibs.json" "$runtime_info" "$COMPRESS" "$XZ_PRESET" "$XZ_THREADS" "$SOURCE_DATE_EPOCH" "$RUNTIME_LAYERS" "${extra_debs[@]}" <<'PYEOF'
import json, os, posixpath, stat, sys
rtlib, abi, base_tar, node_tar, py_tar, agy_dir, bridge_dir, assets_dir, base_cache, report_path, jni_path, rt_info_str, compress, xz_preset, xz_threads, epoch, layered_flag, *extra_debs = sys.argv[1:]
sys.path.insert(0, rtlib)
import rtbuild

rtbuild.ENGINE_PATHS.extend(["opt/agy", "opt/agy-go", "usr/local/bin/agy"])

class Args:
    pass

args = Args()
args.abi = abi
args.base = base_tar
args.node = node_tar
args.python = py_tar
args.deb = extra_debs
args.dsh_prefix = os.path.join(os.path.dirname(agy_dir), "empty-dsh")
args.pnpm_prefix = None
args.bridge = None
args.out = os.path.join(assets_dir, f"rootfs-{abi}.tar.{compress}") if layered_flag == "0" else None
args.base_out = os.path.join(assets_dir, f"base-{abi}.tar.{compress}") if layered_flag == "1" else None
args.engine_out = os.path.join(assets_dir, f"engine-{abi}.tar.{compress}") if layered_flag == "1" else None
args.base_cache = base_cache if layered_flag == "1" else None
args.report = report_path
args.runtime_info = rt_info_str
args.compress = compress
args.xz_preset = int(xz_preset)
args.gzip_level = 6
args.threads = int(xz_threads)
args.epoch = int(epoch)
args.prune_dev_metadata = True

# Run base assembly via rtbuild with patched overlay
orig_overlay = rtbuild.overlay_entries
def agy_overlay(runtime_info, with_python=False, with_pnpm=False, with_bridge=False):
    E = orig_overlay(runtime_info, with_python=with_python, with_pnpm=False, with_bridge=False)
    E["etc/dsh-app/dsh-web.patch.yml"] = rtbuild.Entry(
        "file", 0o644, data=b"# AGY Go bridge runtime overlay\n[]\n", origin="overlay"
    )
    E["usr/local/bin/dsh"] = rtbuild.Entry(
        "file", 0o755,
        data=b"#!/bin/sh\nexec /opt/node/bin/node /opt/agy-go/agy-dsh-bridge/bin/dsh-shim.mjs \"$@\"\n",
        origin="overlay",
    )
    E["root/.gemini"] = rtbuild.Entry("dir", 0o700, origin="overlay")
    E["root/.gemini/config"] = rtbuild.Entry("dir", 0o700, origin="overlay")
    E["root/.agy-go"] = rtbuild.Entry("dir", 0o700, origin="overlay")
    # Inject /opt/agy and /opt/agy-go trees
    for root_dir, dest_prefix in ((agy_dir, "opt/agy"), (bridge_dir, "opt/agy-go/agy-dsh-bridge")):
        for cur, dirs, files in os.walk(root_dir):
            rel_dir = os.path.relpath(cur, root_dir).replace(os.sep, "/")
            rel_dir = "" if rel_dir == "." else rel_dir
            for fname in files:
                full = os.path.join(cur, fname)
                rel = (rel_dir + "/" if rel_dir else "") + fname
                st = os.lstat(full)
                if stat.S_ISLNK(st.st_mode):
                    E[f"{dest_prefix}/{rel}"] = rtbuild.Entry("symlink", 0o777, link=os.readlink(full), origin="bridge")
                else:
                    mode = 0o755 if (st.st_mode & 0o111) else 0o644
                    E[f"{dest_prefix}/{rel}"] = rtbuild.Entry("file", mode, path=full, origin="bridge")
    if os.path.isfile(os.path.join(agy_dir, "agy")):
        E["usr/local/bin/agy"] = rtbuild.Entry("symlink", 0o777, link="../../../opt/agy/agy", origin="overlay")
    return E

rtbuild.overlay_entries = agy_overlay
rtbuild.cmd_assemble(args)

rt_obj = json.loads(rt_info_str)
versions = {
    "runtimeVersion": rt_obj["runtimeVersion"],
    "dshVersion": rt_obj["dshVersion"],
    "nodeVersion": rt_obj["nodeVersion"],
    "pnpmVersion": "",
    "ubuntuVersion": rt_obj["ubuntuVersion"],
    "prootVersion": rt_obj["prootVersion"],
    "tallocVersion": os.environ.get("TALLOC_VERSION", "2.5.0"),
    "androidShmemVersion": os.environ.get("SHMEM_VERSION", "0.7"),
    "dshPatches": [],
    "dshGoBridge": rt_obj["dshGoBridge"],
    "build": {"agyVersion": rt_obj["dshVersion"], "sourceDateEpoch": int(epoch)},
}
m_args = Args()
m_args.abi = abi
m_args.report = report_path
m_args.jnilibs = jni_path
m_args.versions = json.dumps(versions)
m_args.out = os.path.join(assets_dir, "manifest.json")
rtbuild.cmd_manifest(m_args)
PYEOF

  log "$abi complete: $(ls -lh "$assets")"
}

main() {
  local -a abis=()
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --abi) abis+=("$2"); shift 2 ;;
      arm64-v8a|x86_64) abis+=("$1"); shift ;;
      *) die "unknown argument: $1" ;;
    esac
  done
  [[ ${#abis[@]} -gt 0 ]] || abis=(arm64-v8a)
  mkdir -p "$CACHE" "$WORK" "$OUT"
  for abi in "${abis[@]}"; do
    build_abi "$abi"
  done
}

main "$@"
