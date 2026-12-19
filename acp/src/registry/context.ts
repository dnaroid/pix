/** Desktop dialogs; no extension/runtime lifecycle is involved. */
export interface RegistryContext {
	readonly cwd: string;
	readonly hasUI: boolean;
	/** Present only while executing a Desktop action under the library lock. */
	readonly review?: { decide(prompt: Confirmation): boolean; beforeWrite(): void };
	readonly ui: {
		confirm(title: string, message: string, signal?: AbortSignal): Promise<boolean>;
		input(title: string, prefill?: string): Promise<string | undefined>;
		editor(title: string, prefill?: string): Promise<string | undefined>;
		notify(message: string, type?: "info" | "warning" | "error"): void;
	};
}

export interface RegistryExecutor {
	exec(command: string, args: string[], options: { cwd: string; timeout: number; signal?: AbortSignal }): Promise<{ stdout: string; stderr: string; code: number }>;
}

/** No dialogs: confirmations refuse, notices are dropped. */
export function headlessRegistryContext(cwd: string): RegistryContext {
	return {
		cwd,
		hasUI: false,
		ui: {
			confirm: async () => false,
			input: async () => undefined,
			editor: async () => undefined,
			notify: () => undefined,
		},
	};
}

export function notify(ctx: RegistryContext, message: string, type: "info" | "warning" | "error" = "info"): void {
	ctx.ui.notify(message, type);
}

export class Confirmation {
	constructor(readonly title: string, readonly message: string, readonly evidence: string) {}
}

/** The prompt must precede all action writes. Never put its private evidence on the wire. */
export async function confirmOverwrite(ctx: RegistryContext, title: string, message: string, evidence: readonly unknown[]): Promise<boolean> {
	if (!ctx.hasUI) return false;
	if (ctx.review) return ctx.review.decide(new Confirmation(title, message, JSON.stringify(evidence)));
	return ctx.ui.confirm(title, message);
}
