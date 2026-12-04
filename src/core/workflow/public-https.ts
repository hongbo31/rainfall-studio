import tls from "node:tls";
import { httpsFailureCode } from "../../shared/https-failure";
import { publicIpv4Candidates } from "./public-dns";

const handshakeMs = 2_500;
const addressesPerSource = 3;

function connectAddress(hostname: string, address: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const deadline = AbortSignal.timeout(handshakeMs);
  return new Promise<tls.TLSSocket>((resolve, reject) => {
    const socket = tls.connect({ host: address, port: 443, servername: hostname,
      rejectUnauthorized: true, ALPNProtocols: ["http/1.1"] });
    let pending = true;
    const cleanup = () => {
      pending = false;
      deadline.removeEventListener("abort", timeout);
      signal.removeEventListener("abort", abort);
      socket.off("secureConnect", connected);
    };
    const fail = (error: unknown) => {
      if (!pending) return;
      cleanup();
      socket.destroy();
      reject(error);
    };
    const timeout = () => fail(Error("HTTP_CONNECT_TIMEOUT"));
    const abort = () => fail(signal.reason);
    const connected = () => {
      if (!socket.authorized) return fail(Error("HTTP_TLS_FAILED"));
      cleanup();
      resolve(socket);
    };
    // Keep the error listener through the handoff to HTTPS, including the async dispatch guard.
    socket.on("error", fail);
    socket.once("close", () => {
      fail(Error("HTTP_REQUEST_FAILED"));
      socket.off("error", fail);
    });
    socket.once("secureConnect", connected);
    deadline.addEventListener("abort", timeout, { once: true });
    signal.addEventListener("abort", abort, { once: true });
  });
}

// The caller must validate the original provider URL before connecting. Each attempt only sends a TLS handshake.
export async function connectPublicHttps(hostname: string, signal: AbortSignal, assertActive?: () => void) {
  const tried = new Set<string>();
  const failures = new Set<string>();
  for await (const addresses of publicIpv4Candidates(hostname, signal, assertActive)) {
    const candidates = [...new Set(addresses)].filter(address => !tried.has(address)).slice(0, addressesPerSource);
    for (const address of candidates) {
      assertActive?.();
      tried.add(address);
      try {
        return await connectAddress(hostname, address, signal);
      } catch (error) {
        signal.throwIfAborted();
        const networkCode = httpsFailureCode(error);
        if (networkCode === "HTTP_TLS_FAILED" || (error instanceof Error && error.message === "HTTP_TLS_FAILED"))
          failures.add("HTTP_TLS_FAILED");
        if (networkCode === "HTTP_TIMEOUT" || (error instanceof Error && error.message === "HTTP_CONNECT_TIMEOUT"))
          failures.add("HTTP_CONNECT_TIMEOUT");
      }
    }
  }
  if (failures.has("HTTP_TLS_FAILED")) throw Error("HTTP_TLS_FAILED");
  if (failures.has("HTTP_CONNECT_TIMEOUT")) throw Error("HTTP_CONNECT_TIMEOUT");
  throw Error("HTTP_REQUEST_FAILED");
}
