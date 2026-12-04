import * as fs from "node:fs/promises";
import path from "node:path";
import { ToolError } from "../tools/tool-errors";
import { confineToWorkspace, expandPath, resolveToCwd, tryRealpath } from "../tools/path-utils";
import { hasGlobPattern, isDiagnosticGlob, splitDiagnosticInputs } from "./utils";

async function realOrLexical(input: string): Promise<string> {
	return (await tryRealpath(input)) ?? path.resolve(input);
}

async function pathExists(file: string): Promise<boolean> {
	try {
		await fs.stat(file);
		return true;
	} catch {
		return false;
	}
}

function isPathWithinRoot(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

/** Resolve an explicit absolute path, or confine a relative path to the selected root. */
async function containLspPath(root: string, file: string): Promise<string | null> {
	const expanded = expandPath(file);
	const resolved = resolveToCwd(file, root);
	// An absolute path may name another checkout; the server adds it as a workspace folder.
	if (path.isAbsolute(expanded)) return path.resolve(resolved);
	// confineToWorkspace names files, so it rejects the root itself.
	if (resolved === root) return root;
	return confineToWorkspace(expanded, root);
}

export async function resolveLspPathWithinRoot(root: string, file: string, label = "File"): Promise<string> {
	const contained = await containLspPath(root, file);
	if (contained === null) throw new ToolError(`${label} "${file}" is outside workspace root ${path.resolve(root)}`);
	return contained;
}

async function validateLspGlobWithinRoot(root: string, pattern: string): Promise<void> {
	let branches = [pattern];
	for (let depth = 0; depth < 8; depth++) {
		let expanded = false;
		const next: string[] = [];
		for (const branch of branches) {
			const braces = /\{([^{}]+)\}/.exec(branch);
			if (!braces) {
				next.push(branch);
				continue;
			}
			expanded = true;
			for (const alternative of braces[1].split(",")) {
				next.push(`${branch.slice(0, braces.index)}${alternative}${branch.slice(braces.index + braces[0].length)}`);
			}
		}
		if (next.length > 64) throw new ToolError("Glob has too many brace alternatives");
		branches = next;
		if (!expanded) break;
	}
	if (branches.some(branch => /\{[^{}]+\}/.test(branch))) {
		throw new ToolError("Glob brace alternatives are too deeply nested");
	}

	for (const branch of branches) {
		if (branch.split(/[\\/]/).includes("..")) {
			throw new ToolError(`Glob "${pattern}" escapes workspace root ${path.resolve(root)}`);
		}
		const wildcardIndex = branch.search(/[*?[{]/);
		const prefix = wildcardIndex < 0 ? branch : branch.slice(0, wildcardIndex);
		const anchor =
			prefix === "" ? "." : prefix.endsWith("/") || prefix.endsWith(path.sep) ? prefix : path.dirname(prefix);
		await resolveLspPathWithinRoot(root, anchor, "Glob");
	}
}

export async function getLspWorkspaceRoots(cwd: string, additionalDirectories?: readonly string[]): Promise<string[]> {
	const primary = path.resolve(cwd);
	if (!additionalDirectories?.length) return [primary];
	const candidates = [primary, ...additionalDirectories.map(directory => path.resolve(primary, directory))];
	const canonical = await Promise.all(candidates.map(tryRealpath));
	const seen = new Set<string>();
	return candidates.filter((root, index) => {
		const realRoot = canonical[index];
		// A removed added directory can serve nothing; the session cwd stays the primary root.
		if (realRoot === null && index > 0) return false;
		const key = realRoot ?? root;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

// Keep the summary within the renderer's 60-column error title and put each root on its own line.
function withRootList(summary: string, roots: readonly string[]): string {
	return [summary, ...roots.map(root => `root: ${root}`)].join("\n");
}

/** Globs to validate for a workspace-scoped input, or undefined for one literal file. */
async function diagnosticScope(root: string, file: string): Promise<string[] | undefined> {
	const entries = await splitDiagnosticInputs(file, root);
	const globFlags = await Promise.all(entries.map(entry => isDiagnosticGlob(entry, root)));
	const globs = entries.filter((_, index) => globFlags[index]);
	return entries.length > 1 || globs.length > 0 ? globs : undefined;
}

export async function resolveLspWorkspaceRoot(
	roots: readonly string[],
	options: { workspace?: string; file?: string; action?: string },
): Promise<string> {
	const { workspace, action } = options;
	// Filesystem renames use the explicit workspace or primary root, and validate both operands separately.
	const file = action === "rename_file" ? undefined : options.file;
	const primary = roots[0];
	if (!primary) throw new ToolError("No LSP workspace roots configured");
	const concrete = file && file !== "*" ? file : undefined;
	if (
		concrete &&
		!path.isAbsolute(expandPath(concrete)) &&
		!isPathWithinRoot(primary, resolveToCwd(concrete, primary))
	) {
		throw new ToolError(`File "${concrete}" escapes workspace roots`);
	}
	let selected: string | undefined;
	if (workspace) {
		let matches: string[];
		if (path.isAbsolute(workspace)) {
			const requested = await realOrLexical(workspace);
			const canonical = await Promise.all(roots.map(realOrLexical));
			matches = roots.filter((_, index) => canonical[index] === requested);
		} else {
			matches = roots.filter(root => path.basename(root) === workspace);
		}
		if (matches.length > 1) {
			throw new ToolError(withRootList(`Workspace "${workspace}" is ambiguous; pass an absolute root.`, matches));
		}
		if (matches.length === 0) {
			throw new ToolError(
				withRootList(
					`Unknown workspace "${workspace}".\nFix: /add-dir <dir> to register it (launch flag: --add-dir).`,
					roots,
				),
			);
		}
		selected = matches[0];
	}

	if (!concrete) {
		const workspaceWide =
			file === "*" ||
			action === "reload" ||
			action === "symbols" ||
			action === "capabilities" ||
			action === "request";
		if (!selected && workspaceWide && roots.length > 1) {
			throw new ToolError(withRootList("workspace is required for this action.", roots));
		}
		return selected ?? primary;
	}

	if (action === "diagnostics" && (concrete.includes(";") || hasGlobPattern(concrete))) {
		if (!selected && roots.length > 1) {
			const literal = await Promise.all(
				roots.map(async root => {
					try {
						return (await diagnosticScope(root, concrete)) === undefined;
					} catch {
						return false;
					}
				}),
			);
			if (!literal.some(Boolean)) {
				throw new ToolError(withRootList("workspace is required for this action.", roots));
			}
		} else {
			const root = selected ?? primary;
			const globs = await diagnosticScope(root, concrete);
			if (globs) {
				for (const pattern of globs) await validateLspGlobWithinRoot(root, pattern);
				return root;
			}
		}
	}

	if (selected || roots.length === 1) {
		const root = selected ?? primary;
		await resolveLspPathWithinRoot(root, concrete);
		return root;
	}
	if (path.isAbsolute(expandPath(concrete))) {
		const target = await realOrLexical(resolveToCwd(concrete, primary));
		const canonical = await Promise.all(roots.map(realOrLexical));
		const best = canonical.reduce(
			(index, root, current) =>
				isPathWithinRoot(root, target) && (index < 0 || root.length > canonical[index]!.length) ? current : index,
			-1,
		);
		// Outside every root: the session server adds the file's checkout as a workspace folder.
		return roots[best] ?? primary;
	}

	// A root where the path escapes through a symlink is not a candidate.
	const contained = await Promise.all(roots.map(root => containLspPath(root, concrete)));
	const exists = await Promise.all(contained.map(candidate => candidate !== null && pathExists(candidate)));
	const matches = roots.filter((_, index) => exists[index]);
	if (matches.length === 1) return matches[0]!;
	if (matches.length > 1) {
		throw new ToolError(withRootList(`Relative path "${concrete}" is ambiguous; pass workspace.`, matches));
	}
	throw new ToolError(withRootList(`workspace is required for missing relative path "${concrete}".`, roots));
}
