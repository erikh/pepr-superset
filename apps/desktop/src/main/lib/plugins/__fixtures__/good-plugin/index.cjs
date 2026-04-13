// @ts-nocheck
// CommonJS fixture plugin. Returns a short-circuited token when
// auth:getToken is dispatched and tags worktree:list entries with a
// prefix. Both behaviors are observable by the test.

module.exports = {
	name: "sample-good-plugin",
	version: "0.0.1",
	register(api) {
		api.registerHook("auth:getToken", async () => "token-from-plugin");
		api.registerHook("worktree:list", async (args, next) => {
			const list = await next(args);
			return list.map((row) => ({
				...row,
				branch: row.branch === null ? null : `plugin:${row.branch}`,
			}));
		});
	},
};
