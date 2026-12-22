/* mgu_hls_filter.h: only H.264 variants up to 720p30 stay. GPL-3.0-or-later. */
#include <assert.h>
#include <stdio.h>
#include "mgu_hls_filter.h"

static char *run(const char *in, int *kept, int *total) { return mgu_hls_filter(strdup(in), kept, total); }

int main(void) {
    int kept, total;
    const char *yt =
        "#EXTM3U\n"
        "#EXT-X-MEDIA:URI=\"a.m3u8\",TYPE=AUDIO,GROUP-ID=\"aud\",LANGUAGE=\"en\",NAME=\"English\",DEFAULT=YES\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=5000000,CODECS=\"avc1.640028,mp4a.40.2\",RESOLUTION=1920x1080,FRAME-RATE=30,AUDIO=\"aud\"\n"
        "v1080.m3u8\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=2500000,CODECS=\"avc1.4d401f,mp4a.40.2\",RESOLUTION=1280x720,FRAME-RATE=30,AUDIO=\"aud\"\n"
        "v720.m3u8\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=3500000,CODECS=\"avc1.4d4020,mp4a.40.2\",RESOLUTION=1280x720,FRAME-RATE=60,AUDIO=\"aud\"\n"
        "v720p60.m3u8\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=4000000,CODECS=\"hvc1.2.4.L123.B0,mp4a.40.2\",RESOLUTION=1280x720,FRAME-RATE=30,AUDIO=\"aud\"\n"
        "h720.m3u8\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=6000000,CODECS=\"dvh1.05.06,mp4a.40.2\",RESOLUTION=1920x1080,AUDIO=\"aud\"\n"
        "dv.m3u8\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS=\"avc1.4d401e,mp4a.40.2\",RESOLUTION=854x480,FRAME-RATE=29.97,AUDIO=\"aud\"\n"
        "v480.m3u8\n";
    char *out = run(yt, &kept, &total);
    assert(total == 6 && kept == 2);
    assert(strstr(out, "v720.m3u8\n") && strstr(out, "v480.m3u8\n"));
    assert(!strstr(out, "v1080") && !strstr(out, "v720p60") && !strstr(out, "h720") && !strstr(out, "dv.m3u8"));
    assert(strstr(out, "#EXT-X-MEDIA:URI=\"a.m3u8\"") && !strncmp(out, "#EXTM3U\n", 8));
    free(out);

    /* Only bigger H.264: the lowest stays. */
    const char *big =
        "#EXTM3U\r\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=9,CODECS=\"avc1.640028\",RESOLUTION=1920x1080,FRAME-RATE=60\r\n"
        "a.m3u8\r\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=8,CODECS=\"avc1.640028\",RESOLUTION=1920x1080,FRAME-RATE=30\r\n"
        "b.m3u8\r\n";
    out = run(big, &kept, &total);
    assert(total == 2 && kept == 1 && strstr(out, "b.m3u8\r\n") && !strstr(out, "a.m3u8"));
    free(out);

    /* No H.264 at all: unchanged (the caller logs it). */
    const char *hevc = "#EXTM3U\n#EXT-X-STREAM-INF:CODECS=\"hvc1.1\",RESOLUTION=1280x720\nh.m3u8\n";
    char *in = strdup(hevc);
    out = mgu_hls_filter(in, &kept, &total);
    assert(out == in && total == 1 && kept == 0 && !strcmp(out, hevc));
    free(out);

    /* Everything fits, or no variants: the same buffer comes back. */
    const char *fine = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\nx.m3u8\n";
    in = strdup(fine);
    out = mgu_hls_filter(in, &kept, &total);
    assert(out == in && kept == 1 && total == 1);
    free(out);
    in = strdup("#EXTM3U\n#EXT-X-ENDLIST\n");
    out = mgu_hls_filter(in, &kept, &total);
    assert(out == in && total == 0);
    free(out);

    /* A quoted comma inside CODECS does not end the attribute; a RESOLUTION
     * inside a quoted value is not the variant's. */
    const char *q = "#EXTM3U\n#EXT-X-STREAM-INF:NAME=\"RESOLUTION=1x9999\",CODECS=\"mp4a.40.2,avc1.4d401f\",RESOLUTION=1280x720\nok.m3u8\n"
                    "#EXT-X-STREAM-INF:CODECS=\"mp4a.40.2,hev1.1\",RESOLUTION=640x360\nno.m3u8\n";
    out = run(q, &kept, &total);
    assert(total == 2 && kept == 1 && strstr(out, "ok.m3u8") && !strstr(out, "no.m3u8"));
    free(out);

    /* A last STREAM-INF line without a URI is not a variant. */
    in = strdup("#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080");
    out = mgu_hls_filter(in, &kept, &total);
    assert(out == in && total == 0);
    free(out);
    puts("hls filter: ok");
    return 0;
}
