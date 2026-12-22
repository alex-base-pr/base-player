#!/bin/sh
# Builds native/msdk/out/bp-msdk-probe in ubuntu:18.04 (needs Docker) and a test
# stream sample.h264 (1280x720, 60 frames, H.264 High). GPL-3.0-or-later.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
docker run --rm --platform linux/amd64 -v "$here:/w" -w /w ubuntu:18.04 sh -c '
    set -e
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq >/dev/null
    apt-get install -y -qq --no-install-recommends build-essential python3 python3-pip python3-setuptools ffmpeg >/dev/null
    pip3 install -q "pyelftools==0.29"
    make -s OUT=out
    ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=1280x720:rate=30 -frames:v 60 -c:v libx264 -profile:v high -pix_fmt yuv420p -bsf:v h264_mp4toannexb -f h264 out/sample.h264
    chown -R '"$(id -u):$(id -g)"' out
'
# starts on glibc 2.27 with the stubs (no GPU in CI: it must fail at init, not crash)
docker run --rm --platform linux/amd64 -v "$here:/w" ubuntu:18.04 sh -c '
    apt-get update -qq >/dev/null; apt-get install -y -qq binutils >/dev/null 2>&1
    interp=$(readelf -l /w/out/bp-msdk-probe | sed -n "s/.*Requesting program interpreter: \(.*\)]/\1/p")
    [ "$interp" = "/lib/ld-linux-x86-64.so.2" ] || { echo "build.sh: interpreter is $interp" >&2; exit 1; }
    ln -sf /lib/x86_64-linux-gnu/ld-2.27.so /lib/ld-linux-x86-64.so.2
    LD_LIBRARY_PATH=/w/out/stub /w/out/bp-msdk-probe /w/out/sample.h264; echo "exit=$?"' | tee "$here/out/ci-run.txt"
grep -q '"stage":"init"' "$here/out/ci-run.txt"
ls -l "$here/out/bp-msdk-probe" "$here/out/sample.h264"
