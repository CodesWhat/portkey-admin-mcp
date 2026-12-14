// Preloaded into every Stryker test process (see stryker.config.mjs, tap.nodeArgs).
//
// The tap runner's hook file registers SIGABRT, SIGINT, SIGHUP and SIGTERM
// listeners that call process.exit(128 + signal). Stryker needs them: it stops a
// test process with a signal, and the listener is what lets the hook write its
// output file first. But the HTTP tests also call process.emit("SIGTERM") and
// process.emit("SIGINT") on purpose to exercise the graceful-shutdown handlers in
// src/lib/http-app.ts, and with the hook's listeners attached the first emit
// kills the test process before it reports a result.
//
// A real signal passes the listener its number as the second argument. An emit
// from the tests doesn't. So keep the hook's listeners, but only run them for
// real signals.
for (const signal of ["SIGABRT", "SIGINT", "SIGHUP", "SIGTERM"]) {
	const hookListeners = process.listeners(signal);
	process.removeAllListeners(signal);
	process.on(signal, (name, number) => {
		if (typeof number !== "number") return;
		for (const listener of hookListeners) listener(name, number);
	});
}
