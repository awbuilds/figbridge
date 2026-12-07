import http from "node:http";
import type { FastifyBaseLogger } from "fastify";

/**
 * Figma's manifest validator rejects IPv4 literals in `devAllowedDomains`, so the
 * development plugin must use `http://localhost:3846`. The bridge binds IPv4
 * (`127.0.0.1`) for the CLI. This tiny loopback-only shim listens on `::1` and proxies
 * to the IPv4 listener so `localhost` works regardless of which family the client
 * resolves first.
 */
export function listenIpv6Loopback(
  targetPort: number,
  log: FastifyBaseLogger,
): Promise<http.Server | null> {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      const upstream = http.request(
        {
          host: "127.0.0.1",
          port: targetPort,
          method: request.method,
          path: request.url,
          headers: request.headers,
        },
        (upstreamResponse) => {
          response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
          upstreamResponse.pipe(response);
        },
      );
      upstream.on("error", (error) => {
        log.warn({ error: error.message }, "IPv6 loopback proxy request failed");
        if (!response.headersSent) response.writeHead(502, { "content-type": "text/plain" });
        response.end("Bad gateway");
      });
      request.on("aborted", () => upstream.destroy());
      response.on("close", () => upstream.destroy());
      request.pipe(upstream);
    });

    // Long-poll responses stay open for tens of seconds; do not time them out.
    server.requestTimeout = 0;
    server.headersTimeout = 0;
    server.keepAliveTimeout = 65_000;

    let settled = false;
    server.on("error", (error: Error) => {
      log.warn(
        { error: error.message, port: targetPort },
        "IPv6 loopback listener unavailable; localhost will use IPv4 only",
      );
      if (!settled) {
        settled = true;
        resolve(null);
      }
    });
    server.listen({ host: "::1", port: targetPort }, () => {
      settled = true;
      resolve(server);
    });
  });
}
