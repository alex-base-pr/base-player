/* Preloaded webtv_tls_dates.so: date-only faults are accepted without asking,
 * any other fault still reaches the connection's own accept-certificate
 * handlers, and nothing changes without BP_CERT_DATE_TOLERANCE=1.
 * Usage: LD_PRELOAD=libbp-webtv-tls.so test_webtv_tls_dates <cert.pem> */
#include <gio/gio.h>
#include <stdio.h>
#include <stdlib.h>

static int asked;
static gboolean refuse(GTlsConnection *c, GTlsCertificate *p, GTlsCertificateFlags e, gpointer d) {
    (void)c; (void)p; (void)e; (void)d; ++asked; return FALSE;
}
static int fails;
static void expect(const char *what, gboolean got, gboolean want, int asked_want) {
    if (got != want || asked != asked_want) { printf("FAIL %s: accepted=%d asked=%d\n", what, got, asked); ++fails; }
    asked = 0;
}

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    GError *error = NULL;
    GTlsCertificate *cert = g_tls_certificate_new_from_file(argv[1], &error);
    if (!cert) { printf("FAIL cert: %s\n", error->message); return 1; }
    GIOStream *base = g_simple_io_stream_new(g_memory_input_stream_new(), g_memory_output_stream_new_resizable());
    GIOStream *tls = g_tls_client_connection_new(base, NULL, &error);
    if (!tls) { printf("FAIL connection: %s\n", error->message); return 1; }
    g_signal_connect(tls, "accept-certificate", G_CALLBACK(refuse), NULL);
    GTlsConnection *c = G_TLS_CONNECTION(tls);

    setenv("BP_CERT_DATE_TOLERANCE", "1", 1);
    expect("expired", g_tls_connection_emit_accept_certificate(c, cert, G_TLS_CERTIFICATE_EXPIRED), TRUE, 0);
    expect("not yet valid", g_tls_connection_emit_accept_certificate(c, cert, G_TLS_CERTIFICATE_NOT_ACTIVATED), TRUE, 0);
    expect("both dates", g_tls_connection_emit_accept_certificate(c, cert, G_TLS_CERTIFICATE_EXPIRED | G_TLS_CERTIFICATE_NOT_ACTIVATED), TRUE, 0);
    expect("unknown CA", g_tls_connection_emit_accept_certificate(c, cert, G_TLS_CERTIFICATE_UNKNOWN_CA), FALSE, 1);
    expect("expired + wrong host", g_tls_connection_emit_accept_certificate(c, cert, G_TLS_CERTIFICATE_EXPIRED | G_TLS_CERTIFICATE_BAD_IDENTITY), FALSE, 1);
    expect("expired + revoked", g_tls_connection_emit_accept_certificate(c, cert, G_TLS_CERTIFICATE_EXPIRED | G_TLS_CERTIFICATE_REVOKED), FALSE, 1);
    setenv("BP_CERT_DATE_TOLERANCE", "0", 1);
    expect("off: expired", g_tls_connection_emit_accept_certificate(c, cert, G_TLS_CERTIFICATE_EXPIRED), FALSE, 1);
    unsetenv("BP_CERT_DATE_TOLERANCE");
    expect("unset: expired", g_tls_connection_emit_accept_certificate(c, cert, G_TLS_CERTIFICATE_EXPIRED), FALSE, 1);
    if (!fails) printf("webtv certificate dates passed\n");
    return fails ? 1 : 0;
}
