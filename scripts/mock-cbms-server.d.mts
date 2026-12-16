export function startMockCbmsServer(options?: { token?: string }): Promise<{
  endpoint: string;
  token: string;
  requests: Array<{ requestKey: string; invoiceId: string }>;
  close: () => Promise<void>;
}>;
