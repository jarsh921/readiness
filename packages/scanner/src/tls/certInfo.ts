import { connect } from "node:tls";

export interface CertificateInfo {
  authorized: boolean;
  authorizationError?: string;
  validFrom?: string;
  validTo?: string;
}

const CONNECT_TIMEOUT_MS = 5000;

/**
 * rejectUnauthorized:false is deliberate — we want the certificate details
 * (and why it failed, if it did) even when the chain/hostname is invalid,
 * rather than have Node throw and give us nothing to report. socket.authorized
 * still reflects real validation, we just don't let it abort the connection.
 */
export function getCertificateInfo(hostname: string, port = 443): Promise<CertificateInfo | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value: CertificateInfo | undefined) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };

    const socket = connect({ host: hostname, port, servername: hostname, rejectUnauthorized: false, timeout: CONNECT_TIMEOUT_MS }, () => {
      const cert = socket.getPeerCertificate();
      if (!cert || Object.keys(cert).length === 0) {
        settle(undefined);
        return;
      }
      settle({
        authorized: socket.authorized,
        authorizationError: socket.authorized ? undefined : String(socket.authorizationError ?? "unknown"),
        validFrom: cert.valid_from,
        validTo: cert.valid_to,
      });
    });

    socket.on("timeout", () => settle(undefined));
    socket.on("error", () => settle(undefined));
  });
}
