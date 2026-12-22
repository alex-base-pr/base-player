// SPDX-License-Identifier: GPL-3.0-or-later
/* bp-msdk-probe - does the head unit's GPU decode H.264 for Base Player?
 *
 * Decodes an Annex-B H.264 file with the Intel Media SDK decoder (decoder_msdk.cpp:
 * waze-on-cluster by Robert Nisipeanu, through Moonride and myAirPlay; VA-API on
 * /dev/dri/renderD128) and, with --mgvf PATH, writes each picture as I420 into an
 * mgu-render frame file of the output size. Prints one JSON line and exits 0 when
 * at least one picture was decoded. Read-only for the car: it opens the render
 * node and, if asked, its own frame file; nothing else.
 *
 *   bp-msdk-probe FILE.h264 [--size 1920x720] [--mgvf /dev/shm/mgu-video-bp-probe] [--dev /dev/dri/renderD128]
 */
#include <chrono>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <string>
#include <vector>
#include <unistd.h>

#include "decoder_msdk.h"
#include "mgvf.h"
#include "mfx/mfxvideo.h"

int hevc_plugin(mfxSession s, void *plugin) { (void) s; (void) plugin; return -1; }   /* H.264 only */

static std::string json_escape(const std::string &s) {
    std::string o;
    for (char c : s) {
        if (c == '"' || c == '\\') { o += '\\'; o += c; }
        else if ((unsigned char) c < 0x20) o += ' ';
        else o += c;
    }
    return o;
}

static int report(bool ok, const std::string &stage, const std::string &err, unsigned long long frames,
                  unsigned long long errors, unsigned w, unsigned h, double ms) {
    printf("{\"ok\":%s,\"stage\":\"%s\",\"error\":\"%s\",\"frames\":%llu,\"errors\":%llu,\"w\":%u,\"h\":%u,\"ms\":%.1f,"
           "\"uid\":%u,\"render_node_rw\":%s}\n",
           ok ? "true" : "false", stage.c_str(), json_escape(err).c_str(), frames, errors, w, h, ms,
           (unsigned) getuid(), access("/dev/dri/renderD128", R_OK | W_OK) == 0 ? "true" : "false");
    return ok ? 0 : 1;
}

int main(int argc, char **argv) {
    const char *file = nullptr, *mgvf_path = nullptr, *dev = "/dev/dri/renderD128";
    unsigned w = 1920, h = 720;
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--size") && i + 1 < argc) {
            if (sscanf(argv[++i], "%ux%u", &w, &h) != 2 || w < 16 || h < 16 || w > 2048 || h > 2048) return report(false, "args", "bad --size", 0, 0, 0, 0, 0);
            w &= ~1u; h &= ~1u;
        } else if (!strcmp(argv[i], "--mgvf") && i + 1 < argc) mgvf_path = argv[++i];
        else if (!strcmp(argv[i], "--dev") && i + 1 < argc) dev = argv[++i];
        else if (!file && argv[i][0] != '-') file = argv[i];
        else return report(false, "args", std::string("unknown argument ") + argv[i], 0, 0, 0, 0, 0);
    }
    if (!file) return report(false, "args", "usage: bp-msdk-probe FILE.h264 [--size WxH] [--mgvf PATH] [--dev NODE]", 0, 0, 0, 0, 0);
    FILE *f = fopen(file, "rb");
    if (!f) return report(false, "input", std::string("cannot open ") + file, 0, 0, 0, 0, 0);
    std::vector<uint8_t> data;
    uint8_t buf[65536];
    size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0 && data.size() < (64u << 20)) data.insert(data.end(), buf, buf + n);
    fclose(f);

    std::string err, warn;
    ytdec::Mgvf mgvf;
    if (mgvf_path && !mgvf.open(mgvf_path, w, h, 3, &err, &warn)) return report(false, "mgvf", err, 0, 0, w, h, 0);
    woc::Decoder dec;
    const auto t0 = std::chrono::steady_clock::now();
    if (!dec.init(dev, w, h, false, &err)) return report(false, "init", err, 0, 0, w, h, 0);
    unsigned long long frames = 0, errors = 0;
    unsigned ow = 0, oh = 0;
    const auto sink = [&](const woc::VideoFrame &fr) {
        if (!fr.y) return;
        frames++; ow = fr.w; oh = fr.h;
        if (fr.corrupted) errors++;
        if (mgvf_path) { ytdec::nv12_to_i420(fr.y, fr.uv, fr.pitch, fr.w, fr.h, mgvf.begin()); mgvf.commit(); }
    };
    if (!dec.feed(data.data(), data.size(), sink, &err, false)) errors++;
    dec.flush(sink);
    const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    dec.shutdown();
    if (mgvf_path) mgvf.close();
    return report(frames > 0, "decode", frames ? "" : (err.empty() ? std::string("no picture decoded") : err), frames, errors, ow, oh, ms);
}
