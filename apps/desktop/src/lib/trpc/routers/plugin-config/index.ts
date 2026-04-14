// Per-plugin configuration tRPC surface.
//
// Plugins that declare a `configSchema` surface in this router's
// `list` query; each entry includes the schema, the current
// non-secret values, and a `secretsSet` map so the renderer can
// show "****** (set)" without ever seeing plaintext.
//
// `update` writes one field at a time — the caller sends `null` to
// clear. Secret-type fields must carry either a non-empty string
// (replace) or null (clear); the renderer must not submit an empty
// string on tab-out because that's indistinguishable from an
// accidental blur.

import type {
	PluginConfigField,
	PluginConfigValue,
} from "@pepr-ai/superset-plugin-api";
import { TRPCError } from "@trpc/server";
import { getConfigStore, getLoadResult } from "main/lib/plugins/init";
import { z } from "zod";
import { publicProcedure, router } from "../..";

const updateInput = z.object({
	pkg: z.string().min(1),
	key: z.string().min(1),
	value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
});

export const createPluginConfigRouter = () => {
	return router({
		list: publicProcedure.query(() => {
			const loadResult = getLoadResult();
			const store = getConfigStore();
			const encryptionAvailable = store?.encryptionAvailable() ?? false;

			const plugins = (loadResult?.loaded ?? [])
				.filter((entry) => entry.configSchema !== null)
				.map((entry) => ({
					pkg: entry.name,
					pluginDir: entry.pluginDir,
					schema: entry.configSchema,
					values: entry.nonSecretValues,
					secretsSet: entry.secretsSet,
				}));

			return {
				encryptionAvailable,
				plugins,
			};
		}),

		update: publicProcedure
			.input(updateInput)
			.mutation(({ input }) => {
				const store = getConfigStore();
				if (store === null) {
					throw new TRPCError({
						code: "INTERNAL_SERVER_ERROR",
						message: "plugin config store is not initialized",
					});
				}

				const loadResult = getLoadResult();
				const loaded = (loadResult?.loaded ?? []).find(
					(entry) => entry.name === input.pkg,
				);
				if (loaded === undefined || loaded.configSchema === null) {
					throw new TRPCError({
						code: "NOT_FOUND",
						message: `plugin ${input.pkg} is not loaded or has no configSchema`,
					});
				}

				const field: PluginConfigField | undefined = loaded.configSchema.find(
					(f) => f.key === input.key,
				);
				if (field === undefined) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: `unknown config key ${input.key} for plugin ${input.pkg}`,
					});
				}

				// Secret semantics: empty string is rejected, null clears.
				if (field.type === "secret") {
					if (input.value !== null && typeof input.value !== "string") {
						throw new TRPCError({
							code: "BAD_REQUEST",
							message: `secret field ${input.key} must be a string or null`,
						});
					}
					if (input.value === "") {
						throw new TRPCError({
							code: "BAD_REQUEST",
							message: `secret field ${input.key}: send null to clear, not an empty string`,
						});
					}
				}

				store.saveField(input.pkg, field, input.value as PluginConfigValue);

				// Mutate the in-memory load result so subsequent `list`
				// queries reflect the change without an app restart. The
				// plugin's own view of the config is still frozen until
				// restart (V1 limitation), which the renderer surfaces.
				if (field.type === "secret") {
					loaded.secretsSet = {
						...loaded.secretsSet,
						[field.key]: input.value !== null,
					};
				} else {
					loaded.nonSecretValues = {
						...loaded.nonSecretValues,
						[field.key]:
							input.value === null
								? (field.default ?? null)
								: (input.value as PluginConfigValue),
					};
				}

				return { ok: true as const, restartRequired: true as const };
			}),
	});
};

export type PluginConfigRouter = ReturnType<typeof createPluginConfigRouter>;
