import { afterEach, describe, expect, it } from "vitest";
import { FakePlugin } from "./support/fake-plugin.js";
import { sampleDocument } from "./support/fixtures.js";
import { cleanupServers, startTestServer, type TestServer } from "./support/server.js";

const servers: TestServer[] = [];

async function server(options: Parameters<typeof startTestServer>[0] = {}): Promise<TestServer> {
  const started = await startTestServer(options);
  servers.push(started);
  return started;
}

afterEach(async () => {
  await cleanupServers(servers);
});

async function createCode(testServer: TestServer): Promise<{ code: string; expiresAt: string }> {
  const { status, body } = await testServer.cliJson<{
    ok: boolean;
    data: { code: string; expiresAt: string };
  }>("/v1/pairing-codes", { method: "POST", body: "{}" });
  expect(status).toBe(200);
  return body.data;
}

function pairRequest(code: string) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      protocolVersion: 1,
      pluginVersion: "0.0.1",
      deviceName: "Test Device",
      document: sampleDocument(),
    }),
  } satisfies RequestInit;
}

describe("pairing codes", () => {
  it("issues an unambiguous XXXX-XXXX code with an expiry", async () => {
    const testServer = await server();
    const created = await createCode(testServer);
    expect(created.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(created.code).not.toMatch(/[IO01]/);
    expect(Date.parse(created.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("rejects an unknown code", async () => {
    const testServer = await server();
    const response = await fetch(`${testServer.baseUrl}/v1/plugin/pair`, pairRequest("ZZZZ-ZZZZ"));
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("PAIRING_CODE_INVALID");
  });

  it("accepts a code once and only once", async () => {
    const testServer = await server();
    const { code } = await createCode(testServer);
    const first = await fetch(`${testServer.baseUrl}/v1/plugin/pair`, pairRequest(code));
    expect(first.status).toBe(200);
    const paired = (await first.json()) as {
      deviceToken: string;
      session: { sessionId: string; sessionToken: string };
      limits: { maxArtifactBytes: number };
    };
    expect(paired.deviceToken.length).toBeGreaterThan(20);
    expect(paired.session.sessionToken.length).toBeGreaterThan(20);
    expect(paired.limits.maxArtifactBytes).toBe(67_108_864);

    const second = await fetch(`${testServer.baseUrl}/v1/plugin/pair`, pairRequest(code));
    expect(second.status).toBe(401);
  });

  it("locks out after five failed attempts", async () => {
    const testServer = await server();
    const { code } = await createCode(testServer);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetch(
        `${testServer.baseUrl}/v1/plugin/pair`,
        pairRequest("AAAA-AAAA"),
      );
      expect(response.status).toBe(401);
    }
    const locked = await fetch(`${testServer.baseUrl}/v1/plugin/pair`, pairRequest(code));
    expect(locked.status).toBe(401);
    const body = (await locked.json()) as {
      error: { code: string; details?: { locked?: boolean } };
    };
    expect(body.error.code).toBe("PAIRING_CODE_INVALID");
    expect(body.error.details?.locked).toBe(true);
  });

  it("rejects an expired code", async () => {
    const testServer = await server({ timings: { pairingTtlMs: 60 } });
    const { code } = await createCode(testServer);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const response = await fetch(`${testServer.baseUrl}/v1/plugin/pair`, pairRequest(code));
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("PAIRING_CODE_EXPIRED");
  });

  it("rejects an unsupported protocol version without consuming the code", async () => {
    const testServer = await server();
    const { code } = await createCode(testServer);
    const response = await fetch(`${testServer.baseUrl}/v1/plugin/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        protocolVersion: 99,
        pluginVersion: "0.0.1",
        document: sampleDocument(),
      }),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("PROTOCOL_MISMATCH");

    const retry = await fetch(`${testServer.baseUrl}/v1/plugin/pair`, pairRequest(code));
    expect(retry.status).toBe(200);
  });
});

describe("sessions", () => {
  it("pairs, lists the session as online and records a heartbeat", async () => {
    const testServer = await server();
    const { code } = await createCode(testServer);
    const plugin = await FakePlugin.pair({ baseUrl: testServer.baseUrl, code });

    const sessions = await testServer.cliJson<{ data: Array<{ id: string; state: string }> }>(
      "/v1/sessions",
    );
    expect(sessions.body.data).toHaveLength(1);
    expect(sessions.body.data[0]?.id).toBe(plugin.sessionId);
    expect(sessions.body.data[0]?.state).toBe("online");

    const heartbeat = await fetch(`${testServer.baseUrl}/v1/plugin/heartbeat`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${plugin.sessionToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ sessionId: plugin.sessionId }),
    });
    expect(heartbeat.status).toBe(200);
    const heartbeatBody = (await heartbeat.json()) as { ok: boolean; serverTime: string };
    expect(heartbeatBody.ok).toBe(true);
    expect(Number.isFinite(Date.parse(heartbeatBody.serverTime))).toBe(true);

    const mismatched = await fetch(`${testServer.baseUrl}/v1/plugin/heartbeat`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${plugin.sessionToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ sessionId: "ses_ffffffffffffffff" }),
    });
    expect(mismatched.status).toBe(400);
  });

  it("connects a device again and revokes the previous session", async () => {
    const testServer = await server();
    const { code } = await createCode(testServer);
    const first = await FakePlugin.pair({ baseUrl: testServer.baseUrl, code });
    const second = await FakePlugin.connect(testServer.baseUrl, first.deviceToken);
    expect(second.sessionId).not.toBe(first.sessionId);

    const stalePoll = await fetch(`${testServer.baseUrl}/v1/plugin/jobs?waitMs=25`, {
      headers: { authorization: `Bearer ${first.sessionToken}` },
    });
    expect(stalePoll.status).toBe(401);
    const body = (await stalePoll.json()) as { error: { code: string } };
    expect(body.error.code).toBe("SESSION_REVOKED");

    const activePoll = await fetch(`${testServer.baseUrl}/v1/plugin/jobs?waitMs=25`, {
      headers: { authorization: `Bearer ${second.sessionToken}` },
    });
    expect(activePoll.status).toBe(204);
  });

  it("revokes one session by id", async () => {
    const testServer = await server();
    const { code } = await createCode(testServer);
    const plugin = await FakePlugin.pair({ baseUrl: testServer.baseUrl, code });

    const removed = await testServer.cliJson<{ data: { revoked: boolean } }>(
      `/v1/sessions/${plugin.sessionId}`,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(200);
    expect(removed.body.data.revoked).toBe(true);

    const poll = await fetch(`${testServer.baseUrl}/v1/plugin/jobs?waitMs=25`, {
      headers: { authorization: `Bearer ${plugin.sessionToken}` },
    });
    expect(poll.status).toBe(401);

    const unknown = await testServer.cliJson<{ error: { code: string } }>(
      "/v1/sessions/ses_aaaaaaaaaaaaaaaa",
      { method: "DELETE" },
    );
    expect(unknown.status).toBe(404);
  });

  it("lists devices without tokens and can revoke everything", async () => {
    const testServer = await server();
    const { code } = await createCode(testServer);
    const plugin = await FakePlugin.pair({ baseUrl: testServer.baseUrl, code, deviceName: "Mac" });

    const devices = await testServer.cliJson<{
      data: Array<{ id: string; name: string; revoked: boolean }>;
    }>("/v1/devices");
    expect(devices.body.data).toHaveLength(1);
    expect(devices.body.data[0]?.name).toBe("Mac");
    expect(devices.body.data[0]?.revoked).toBe(false);
    expect(JSON.stringify(devices.body)).not.toContain(plugin.deviceToken);

    const revoked = await testServer.cliJson<{ data: { devices: number; sessions: number } }>(
      "/v1/devices",
      { method: "DELETE" },
    );
    expect(revoked.body.data.devices).toBe(1);
    expect(revoked.body.data.sessions).toBe(1);

    const connect = await fetch(`${testServer.baseUrl}/v1/plugin/connect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deviceToken: plugin.deviceToken,
        protocolVersion: 1,
        pluginVersion: "0.0.1",
        document: sampleDocument(),
      }),
    });
    expect(connect.status).toBe(401);
    const body = (await connect.json()) as { error: { code: string } };
    expect(body.error.code).toBe("DEVICE_REVOKED");
  });

  it("disconnects the current session on request", async () => {
    const testServer = await server();
    const { code } = await createCode(testServer);
    const plugin = await FakePlugin.pair({ baseUrl: testServer.baseUrl, code });

    const response = await fetch(`${testServer.baseUrl}/v1/plugin/disconnect`, {
      method: "POST",
      headers: { authorization: `Bearer ${plugin.sessionToken}` },
    });
    expect(response.status).toBe(200);

    const poll = await fetch(`${testServer.baseUrl}/v1/plugin/jobs?waitMs=25`, {
      headers: { authorization: `Bearer ${plugin.sessionToken}` },
    });
    expect(poll.status).toBe(401);
  });
});
