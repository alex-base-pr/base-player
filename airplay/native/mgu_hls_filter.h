/* Keeps only the HLS variants the receiver's software decoder can play:
 * H.264, at most 720 lines, at most 30 frames per second. Included by
 * http_handlers.h before the master playlist is stored (patch_hls_filter.py).
 * The idea follows UxPlay 1.74's -custom playlist filter (FDH2/UxPlay 35bc295);
 * the code is ours. GPL-3.0-or-later.
 *
 * mgu_hls_filter(playlist, &kept, &total) returns a new string and frees the
 * input when it removed variants; otherwise it returns the input unchanged.
 * When no variant fits, the lowest H.264 variant stays; with no H.264 variant
 * at all the playlist is left as it is. */
#ifndef MGU_HLS_FILTER_H
#define MGU_HLS_FILTER_H
#include <stdlib.h>
#include <string.h>

#define MGU_HLS_MAX_HEIGHT 720
#define MGU_HLS_MAX_FPS 30.5

struct mgu_hls_variant { const char *start, *end; int height; double fps; int codec_ok; int fits; };

static const char *mgu_hls_line_end(const char *p) {
    const char *e = strchr(p, '\n');
    return e ? e + 1 : p + strlen(p);
}

/* The value of attribute name= on the line [p, end), unquoted; 0 if absent. */
static int mgu_hls_attr(const char *p, const char *end, const char *name, char *out, size_t size) {
    size_t n = strlen(name);
    int quoted = 0;
    for (const char *q = p; q + n <= end; q++) {
        if (*q == '"') { quoted = !quoted; continue; }
        if (quoted || strncmp(q, name, n) || (q != p && q[-1] != ':' && q[-1] != ',')) continue;
        q += n;
        size_t i = 0;
        if (*q == '"') {
            q++;
            while (q < end && *q != '"' && i + 1 < size) out[i++] = *q++;
        } else {
            while (q < end && *q != ',' && *q != '\r' && *q != '\n' && i + 1 < size) out[i++] = *q++;
        }
        out[i] = 0;
        return 1;
    }
    return 0;
}

static int mgu_hls_codec_ok(const char *codecs) {
    static const char *bad[] = { "hvc1", "hev1", "dvh1", "dvhe", "av01", "vp09", "vp9" };
    char lower[256];
    size_t i = 0;
    for (; codecs[i] && i + 1 < sizeof lower; i++)
        lower[i] = (char) (codecs[i] >= 'A' && codecs[i] <= 'Z' ? codecs[i] + 32 : codecs[i]);
    lower[i] = 0;
    for (i = 0; i < sizeof bad / sizeof bad[0]; i++)
        if (strstr(lower, bad[i])) return 0;
    return 1;
}

static char *mgu_hls_filter(char *playlist, int *kept, int *total) {
    *kept = *total = 0;
    if (!playlist) return playlist;
    size_t cap = 16, count = 0;
    struct mgu_hls_variant *v = malloc(cap * sizeof *v);
    if (!v) return playlist;
    for (const char *p = playlist; *p; ) {
        const char *e = mgu_hls_line_end(p);
        if (!strncmp(p, "#EXT-X-STREAM-INF:", 18) && *e) {
            if (count == cap) {
                struct mgu_hls_variant *n = realloc(v, 2 * cap * sizeof *v);
                if (!n) { free(v); return playlist; }
                v = n; cap *= 2;
            }
            struct mgu_hls_variant *x = &v[count++];
            char value[256];
            x->start = p;
            x->end = mgu_hls_line_end(e);   /* the attribute line and its URI */
            x->height = 0;
            if (mgu_hls_attr(p, e, "RESOLUTION=", value, sizeof value)) {
                const char *by = strchr(value, 'x');
                x->height = by ? atoi(by + 1) : 0;
            }
            x->fps = mgu_hls_attr(p, e, "FRAME-RATE=", value, sizeof value) ? atof(value) : 0;
            x->codec_ok = mgu_hls_attr(p, e, "CODECS=", value, sizeof value) ? mgu_hls_codec_ok(value) : 1;
            x->fits = x->codec_ok && x->height <= MGU_HLS_MAX_HEIGHT && x->fps <= MGU_HLS_MAX_FPS;
            e = x->end;
        }
        p = e;
    }
    *total = (int) count;
    size_t fit = 0, codec = 0, lowest = count;
    for (size_t i = 0; i < count; i++) {
        if (v[i].fits) fit++;
        if (v[i].codec_ok) {
            codec++;
            if (lowest == count || v[i].height < v[lowest].height ||
                (v[i].height == v[lowest].height && v[i].fps < v[lowest].fps)) lowest = i;
        }
    }
    if (!codec || fit == count) { *kept = codec ? (int) count : 0; free(v); return playlist; }
    if (!fit) v[lowest].fits = 1, fit = 1;
    char *out = malloc(strlen(playlist) + 1);
    if (!out) { free(v); return playlist; }
    char *w = out;
    const char *p = playlist;
    for (size_t i = 0; i < count; i++) {
        memcpy(w, p, (size_t) (v[i].start - p)); w += v[i].start - p;
        if (v[i].fits) { memcpy(w, v[i].start, (size_t) (v[i].end - v[i].start)); w += v[i].end - v[i].start; }
        p = v[i].end;
    }
    strcpy(w, p);
    *kept = (int) fit;
    free(v);
    free(playlist);
    return out;
}
#endif
