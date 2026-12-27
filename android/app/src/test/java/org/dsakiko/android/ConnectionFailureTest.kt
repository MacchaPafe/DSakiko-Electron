package org.dsakiko.android

import java.io.IOException
import java.net.SocketException
import java.security.cert.CertificateExpiredException
import javax.net.ssl.SSLException
import org.junit.Assert.assertEquals
import org.junit.Test

class ConnectionFailureTest {
    @Test fun handshakeEvidence() {
        assertEquals("identity", connectionFailure(IOException(SSLException(PinnedKeyMismatch()))).code)
        assertEquals("certificate_time", connectionFailure(SSLException(CertificateExpiredException())).code)
        assertEquals("offline", connectionFailure(SSLException(SocketException())).code)
        assertEquals("tls", connectionFailure(SSLException("reset")).code)
        assertEquals("offline", connectionFailure(IOException()).code)
    }

    @Test fun addressProbeRecognizesOnlyExpectedHealthResponses() {
        assertEquals(true, probeReachedGateway(400, "unauthorized"))
        assertEquals(true, probeReachedGateway(401, null))
        assertEquals(true, probeReachedGateway(200, null))
        assertEquals(false, probeReachedGateway(400, "forbidden_origin"))
        assertEquals(false, probeReachedGateway(400, null))
        assertEquals(false, probeReachedGateway(503, "unauthorized"))
    }
}
