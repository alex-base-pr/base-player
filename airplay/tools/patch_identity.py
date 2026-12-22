"""The receiver's AirPlay identity, chosen when it starts.

AppleTV5,4 / 366.0 by default: iOS 27 is reported to send screen-mirroring
video during a wireless CarPlay session only to a receiver that announces
that model (found by aurelmarius/bmw-apps, myAirPlay; uxplay-mgu/patch.py).
MGU_MODEL / MGU_SRCVERS select another one, e.g. UxPlay's own AppleTV3,2 /
220.68, without another build. Every use of the two macros takes a C string
(strlen, plist_new_string); only raop.c's Server header was a literal
concatenation and is built at run time. Applied after every other raop.c
patch. GPL-3.0-or-later.
"""


def once(text, old, new):
    if text.count(old) != 1:
        raise RuntimeError('Unexpected identity source: ' + old[:80])
    return text.replace(old, new)


GLOBAL = '''/* MGU: the identity comes from the environment (patch_identity.py). */
#include <stdio.h>
#include <stdlib.h>
static inline const char *mgu_identity_env(const char *name, const char *fallback) {
    const char *value = getenv(name);
    return value && *value && __builtin_strlen(value) < 32 ? value : fallback;
}
static inline const char *mgu_identity_server(void) {
    static char header[48];
    snprintf(header, sizeof header, "AirTunes/%s", mgu_identity_env("MGU_SRCVERS", "366.0"));
    return header;
}
#define GLOBAL_MODEL    mgu_identity_env("MGU_MODEL", "AppleTV5,4")
#define GLOBAL_VERSION  mgu_identity_env("MGU_SRCVERS", "366.0")'''


def patch(upstream, source):
    text = (upstream / 'lib/global.h').read_text()
    text = once(text, '#define GLOBAL_MODEL    "AppleTV3,2"\n#define GLOBAL_VERSION  "220.68"', GLOBAL)
    (source / 'lib/global.h').write_text(text)
    path = source / 'lib/raop.c'
    raop = path.read_text()
    raop = once(raop, '"Server", "AirTunes/"GLOBAL_VERSION)', '"Server", mgu_identity_server())')
    path.write_text(raop)
