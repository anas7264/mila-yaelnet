"use strict";

/**
 * Vercel Node Function entrypoint. Gemini credentials are read only at runtime
 * from server-side environment variables; this module is never imported by the
 * browser. When the key or quota service is absent, the browser client safely
 * falls back to Mila's deterministic local learning engine.
 */
const { createGeminiHandler } = require("../server/gemini-core");

module.exports = createGeminiHandler();
