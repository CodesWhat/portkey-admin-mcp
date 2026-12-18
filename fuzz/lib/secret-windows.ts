import assert from "node:assert/strict";

// Shared oracle helper for the redaction targets. A check that only looks for
// the whole planted secret misses a partial leak, such as a mask that cuts the
// value short and leaves its tail behind. This one fails when any 8-character
// window of the secret shows up in the output.

export const WINDOW_LENGTH = 8;

// `original` with every planted secret blanked out. A window that still occurs
// in this text is not a leak: the surrounding text had it before any secret
// was planted, so the output may keep it.
export function withoutSecrets(
	original: string,
	secrets: readonly string[],
): string {
	let out = original;
	for (const secret of secrets) {
		if (secret !== "") out = out.split(secret).join("\u0000");
	}
	return out;
}

// Asserts that no 8-character window of `secret` survives in `output`, except
// a window that already appears in `context`, the original text with all the
// secrets removed. A secret shorter than a window is checked whole.
export function assertNoSecretWindow(
	output: string,
	secret: string,
	context: string,
	at: string,
): void {
	if (secret.length < WINDOW_LENGTH) {
		assert.ok(!output.includes(secret), `${secret} survived in ${at}`);
		return;
	}
	for (let i = 0; i + WINDOW_LENGTH <= secret.length; i++) {
		const window = secret.slice(i, i + WINDOW_LENGTH);
		if (context.includes(window)) continue;
		assert.ok(
			!output.includes(window),
			`partial secret ${window} (offset ${i} of ${secret}) survived in ${at}: ${output}`,
		);
	}
}

// The same check for a list of secrets, with the context built from `original`.
export function assertNoSecretWindows(
	output: string,
	secrets: readonly string[],
	original: string,
	at: string,
): void {
	const context = withoutSecrets(original, secrets);
	for (const secret of secrets) {
		assertNoSecretWindow(output, secret, context, at);
	}
}
