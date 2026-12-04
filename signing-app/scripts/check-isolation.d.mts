export const ALLOWED_ENV: Set<string>;
export function isolationViolations(root: string): string[];
export function deployTargetViolation(env: Record<string, string | undefined>): string | null;
