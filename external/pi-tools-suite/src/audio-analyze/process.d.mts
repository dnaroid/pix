export function runProcess(command: string, args: string[], options?: { signal?: AbortSignal; timeout?: number; maxOutputBytes?: number }): Promise<string>;
export function waitForConsent<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T>;
