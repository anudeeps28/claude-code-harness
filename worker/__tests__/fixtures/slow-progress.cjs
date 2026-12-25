// Loaded with --require: a progress.js that is run as a program of its own is slow to start, as on a busy machine.
if (/[\\/]progress\.js$/.test(process.argv[1] ?? '')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000);
