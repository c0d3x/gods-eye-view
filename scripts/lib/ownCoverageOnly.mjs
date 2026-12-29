/**
 * Preloaded into coverage runs (checkedTests.mjs): a test file's process
 * records its own coverage and passes the setting on to nothing it starts.
 *
 * Node hands NODE_V8_COVERAGE to every descendant. Recording allocates, so
 * the allocation tests that measure a child of their own fail under it, and a
 * child killed while it writes its record leaves a file that Node cannot
 * parse, which loses the whole report. By now Node has read the setting for
 * this process, so removing it changes only what comes after.
 */
if (process.env.NODE_TEST_CONTEXT) delete process.env.NODE_V8_COVERAGE;
