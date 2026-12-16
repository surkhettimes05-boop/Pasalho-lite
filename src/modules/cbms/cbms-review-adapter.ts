import { createHash } from "node:crypto";
import { BusinessError } from "@/lib/business-error";

export type MockDeliveryOutcome = {
  kind: "ACKNOWLEDGED" | "REJECTED" | "RETRYABLE_NOT_SENT" | "AUTH_FAILURE" |
    "DUPLICATE" | "MALFORMED" | "AMBIGUOUS";
  code: string;
  httpStatus?: number;
  evidenceSha256?: string;
};
export type MockCbmsAdapter = {
  send: (request: { invoiceId: string; documentSha256: string; requestKey: string }) =>
    Promise<MockDeliveryOutcome>;
};

// No official endpoint or payload is implemented. Only the synthetic loopback
// protocol can be instantiated, and only in an explicitly enabled test process.
export function assertCbmsSimulationEnabled() {
  if (process.env.CBMS_SIMULATION_ENABLED !== "true" || process.env.APP_ENV !== "test") {
    throw new BusinessError("CBMS_SIMULATION_DISABLED", "CBMS simulation is disabled outside explicit disposable tests.");
  }
}

export function createLoopbackMockAdapter(endpoint: string, token: string, scenario = "ACK"): MockCbmsAdapter {
  assertCbmsSimulationEnabled();
  const target = new URL(endpoint);
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" ||
      target.pathname !== "/mock/cbms" || !target.port || target.username || target.password ||
      target.search || target.hash || token.length < 32) {
    throw new BusinessError("CBMS_MOCK_CONFIG", "Mock transport requires a loopback endpoint and a synthetic token.");
  }
  return { send: async (request) => {
    assertCbmsSimulationEnabled();
    let response: Response;
    try {
      response = await fetch(target, { method: "POST", cache: "no-store",
        headers: { "content-type": "application/json", "x-mock-token": token, "x-mock-scenario": scenario },
        body: JSON.stringify(request), signal: AbortSignal.timeout(1200) });
    } catch (error) {
      const cause = error as { cause?: { code?: string }; name?: string };
      return { kind: cause.cause?.code === "ECONNREFUSED" ? "RETRYABLE_NOT_SENT" : "AMBIGUOUS",
        code: cause.cause?.code === "ECONNREFUSED" ? "MOCK_CONNECT_REFUSED" :
          cause.name === "TimeoutError" || cause.name === "AbortError" ? "MOCK_TIMEOUT" : "MOCK_NETWORK_UNKNOWN" };
    }
    const body = await response.text();
    const evidenceSha256 = createHash("sha256").update(body).digest("hex");
    const basic = { httpStatus: response.status, evidenceSha256 };
    if (response.status === 401 || response.status === 403) return { kind: "AUTH_FAILURE", code: "MOCK_AUTH", ...basic };
    if (response.status === 409) return { kind: "DUPLICATE", code: "MOCK_DUPLICATE", ...basic };
    if (response.status === 422) return { kind: "REJECTED", code: "MOCK_REJECTED", ...basic };
    if (!response.ok) return { kind: "AMBIGUOUS", code: "MOCK_HTTP_UNKNOWN", ...basic };
    try {
      const parsed = JSON.parse(body) as { outcome?: unknown; code?: unknown };
      if (parsed.outcome === "ACKNOWLEDGED" && parsed.code === "MOCK_OK") {
        return { kind: "ACKNOWLEDGED", code: "MOCK_OK", ...basic };
      }
      if (parsed.outcome === "REJECTED" && parsed.code === "MOCK_REJECTED") {
        return { kind: "REJECTED", code: "MOCK_REJECTED", ...basic };
      }
    } catch { /* malformed synthetic response */ }
    return { kind: "MALFORMED", code: "MOCK_MALFORMED", ...basic };
  } };
}
