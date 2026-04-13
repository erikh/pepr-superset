// Fixture plugin with an invalid shape: missing `register()`. The loader
// should reject this and record it under `failed`.
module.exports = {
	name: "sample-bad-plugin",
	version: "0.0.1",
};
