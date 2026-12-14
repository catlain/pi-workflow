import { createConfig } from "../vitest.config.base";

export default createConfig({
	alias: {
		"@earendil-works/pi-coding-agent": true,
		"@earendil-works/pi-tui": true,
	},
	include: ["tests/**/*.test.ts"],
	test: {
		coverage: {
			exclude: [
				"types.ts",
				"research-types.ts",
				"vitest.config.*",
			],
		},
	},
});
