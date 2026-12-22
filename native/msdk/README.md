# native/msdk — GPU decoding, reconnaissance (branch `gpu-decode`, not in the Store)

`bp-msdk-probe` answers the questions the GPU decoder for Base Player depends on, on the car
itself: can the receiver's process open the render node, does the Intel Media SDK session open,
and does H.264 decode into an mgu-render frame file (MGVF). It changes nothing on the head unit:
it opens `/dev/dri/renderD128` and, when asked, its own frame file.

| File | From |
|---|---|
| `src/decoder_msdk.cpp`, `.h`, `src/nal_reader.cpp`, `.h` | Robert Nisipeanu's waze-on-cluster decoder ([robertnisipeanu/idrive-apps](https://github.com/robertnisipeanu/idrive-apps)), through [JustAnotherPU/moonride](https://github.com/JustAnotherPU/moonride) `native/mgu-moonlight` (commit `a834a14`) and [aurelmarius/bmw-apps](https://github.com/aurelmarius/bmw-apps) `native/uxplay-mgu/video` (commit `6315e0a`); GPL-3.0-or-later, unchanged |
| `src/mgvf.cpp`, `.h` | Moonride (same commit) via myAirPlay: the MGVF frame file and NV12 → I420; GPL-3.0-or-later, unchanged |
| `abi/include/mfx/` | Intel Media SDK headers as Moonride vendors them (MIT, `abi/include/mfx/LICENSE`) |
| `abi/*.symbols`, `tools/ramses_abi.py`, `tools/woc_abi.py` | export lists of the unit's `libmfxhw64`, `libva`, `libva-drm`, the stub generator and import check (Robert Nisipeanu, GPL-3.0-or-later), via Moonride and myAirPlay |
| `src/probe.cpp`, `Makefile`, `build.sh` | ours |

Build (Docker): `native/msdk/build.sh` → `out/bp-msdk-probe` (glibc 2.27, static libstdc++, loader
`/lib/ld-linux-x86-64.so.2`), `out/sample.h264` (1280x720, 60 frames). The build also starts it in
ubuntu:18.04 against the link stubs, where it must stop at `init` (no GPU), not crash.

## On the car (by hand, with SSH open for the session)

Copy the two files to `/tmp` and run, first as root, then as the receiver's user:

```
/tmp/bp-msdk-probe /tmp/sample.h264
/tmp/bp-msdk-probe /tmp/sample.h264 --mgvf /dev/shm/mgu-video-bp-probe
setpriv --reuid=<receiver uid> --regid=<uid> --groups=903,904,905,917,12202,13003 /tmp/bp-msdk-probe /tmp/sample.h264
rm -f /dev/shm/mgu-video-bp-probe
```

What each answer means:
- `"ok":true,"frames":60` — the GPU decodes for that user; `ms` is the time for 60 frames.
- `"stage":"init"` with `open /dev/dri/renderD128: Permission denied` as the receiver's user — the
  receiver needs the group that owns the node (`ls -l /dev/dri`); `backend_launch.c` sets the groups.
- `"stage":"init"` with an MFX error — the session does not open: the in-process route is closed.
- a crash or a missing library — the unit's `libmfxhw64` / `libva` differ from the export lists.

Nothing here is wired into the receiver yet; see docs/plans/2026-12-23-video-plan.md, W4.
