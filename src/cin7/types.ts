export interface Cin7Credentials {
  accountId: string;
  applicationKey: string;
  baseUrl: string;
  /** Set by loadCin7Credentials: which organisation and instance these credentials belong to (used by the Production write control). */
  orgId?: string;
  instanceId?: string;
}
