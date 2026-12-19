// The WHATWG URL parser is a global in every runtime this package runs in (Node, browsers): only its type is declared.
declare const URL: new (input: string) => { readonly hostname: string };

/**
 * Whether `baseUrl` names this machine: a loopback host (`localhost`,
 * `*.localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`) or a unix socket.
 */
export function isLocalEndpoint(baseUrl: string): boolean {
  const trimmed = baseUrl.trim();
  if (trimmed.startsWith("/") || /^unix:/i.test(trimmed) || /^http\+unix:/i.test(trimmed)) return true;
  let host: string;
  try {
    host = new URL(trimmed).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0.0.0.0" || /^127(?:\.\d{1,3}){3}$/.test(host);
}
