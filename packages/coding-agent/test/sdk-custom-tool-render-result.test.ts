import { expect, test } from "bun:test";
import { Type } from "@oh-my-pi/omptype/typebox";
import { customToolToDefinition } from "@oh-my-pi/pi-coding-agent/sdk";
import { builtinThemes } from "@oh-my-pi/pi-tui/theme/loader";
import { createTheme } from "@oh-my-pi/pi-tui/theme/theme";
import { extensionTheme } from "../src/ui/extensions/render-output";

test("the SDK custom-tool adapter forwards optional arguments to the result renderer", () => {
	const result = { content: [{ type: "text" as const, text: "Found a match" }] };
	const definition = customToolToDefinition({
		name: "test_search",
		label: "Test Search",
		description: "Searches for a match",
		parameters: Type.Object({ query: Type.String() }),
		execute: async () => result,
		renderResult: (_result, _options, _theme, args) =>
			args && typeof args === "object" && "query" in args && typeof args.query === "string"
				? `Matches for ${args.query}`
				: "Matches",
	});
	const options = { expanded: false, isPartial: false };
	const theme = extensionTheme(createTheme(builtinThemes().dark!));

	expect(definition.renderResult?.(result, options, theme, { query: "needle" })).toBe("Matches for needle");
	expect(definition.renderResult?.(result, options, theme)).toBe("Matches");
});
