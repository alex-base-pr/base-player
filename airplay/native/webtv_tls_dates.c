/* Base Player Web TV — certificate dates forgiven like the receiver's. GPL-3.0-or-later.
 *
 * WebKit's network process refuses any certificate fault and offers no way to
 * forgive only dates. glib-networking asks g_tls_connection_emit_accept_certificate()
 * whenever a peer certificate has faults; this library, preloaded by
 * base-player-webtv only when BP_CERT_DATE_TOLERANCE=1 (the setting, or a car
 * clock behind the build day), answers yes for date-only faults (not yet valid,
 * expired) and leaves every other fault (unknown CA, wrong host, revoked,
 * insecure) to WebKit as before. Says MGU_TLS_DATE_TOLERATED once per process. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <gio/gio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "../../native/bp_error.h"

G_STATIC_ASSERT((int)BP_TLS_NOT_ACTIVATED == (int)G_TLS_CERTIFICATE_NOT_ACTIVATED);
G_STATIC_ASSERT((int)BP_TLS_EXPIRED == (int)G_TLS_CERTIFICATE_EXPIRED);
G_STATIC_ASSERT((int)BP_TLS_UNKNOWN_CA == (int)G_TLS_CERTIFICATE_UNKNOWN_CA);
G_STATIC_ASSERT((int)BP_TLS_BAD_IDENTITY == (int)G_TLS_CERTIFICATE_BAD_IDENTITY);

typedef gboolean (*EmitFn)(GTlsConnection *, GTlsCertificate *, GTlsCertificateFlags);

gboolean g_tls_connection_emit_accept_certificate(GTlsConnection *conn, GTlsCertificate *peer_cert, GTlsCertificateFlags errors) {
    static EmitFn real;
    static int said;
    const char *on = getenv("BP_CERT_DATE_TOLERANCE");
    if (errors && on && strcmp(on, "1") == 0 && bp_tls_accept((unsigned)errors, 1)) {
        if (!__atomic_exchange_n(&said, 1, __ATOMIC_SEQ_CST)) {
            static const char line[] = "MGU_TLS_DATE_TOLERATED\n";
            ssize_t n = write(1, line, sizeof line - 1);
            (void)n;
        }
        return TRUE;
    }
    if (!__atomic_load_n(&real, __ATOMIC_ACQUIRE))
        __atomic_store_n(&real, (EmitFn)dlsym(RTLD_NEXT, "g_tls_connection_emit_accept_certificate"), __ATOMIC_RELEASE);
    return real ? real(conn, peer_cert, errors) : FALSE;
}
