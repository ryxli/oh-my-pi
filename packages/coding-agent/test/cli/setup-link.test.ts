import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "../../../..");
const packageDir = path.join(repoRoot, "packages/coding-agent");
const launcher = path.join(packageDir, "scripts/omp");
const posixTest = test.skipIf(process.platform === "win32");

async function withSetup(check: (setup: () => Promise<number>, bin: string, globalDir: string) => Promise<void>) {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "omp-setup-link-"));
	try {
		const home = path.join(root, "home");
		const bin = path.join(root, "bin");
		const globalDir = path.join(root, "global");
		await fs.mkdir(home);
		await fs.mkdir(bin);
		const shim = path.join(root, "bun");
		await fs.writeFile(
			shim,
			`#!/bin/sh
case "$*" in
	install|"run build:native") exit 0 ;;
esac
exec "$SETUP_TEST_BUN" "$@"
`,
			{ mode: 0o755 },
		);
		const setup = () =>
			Bun.spawn([process.execPath, "scripts/setup.ts"], {
				cwd: repoRoot,
				env: {
					...process.env,
					HOME: home,
					BUN_INSTALL: path.join(root, ".bun"),
					BUN_INSTALL_BIN: bin,
					BUN_INSTALL_GLOBAL_DIR: globalDir,
					BUN_INSTALL_CACHE_DIR: path.join(root, "cache"),
					PATH: `${root}${path.delimiter}${process.env.PATH}`,
					SETUP_TEST_BUN: process.execPath,
				},
				stdout: "ignore",
				stderr: "ignore",
			}).exited;
		await check(setup, bin, globalDir);
	} finally {
		await fs.rm(root, { recursive: true, force: true });
	}
}

posixTest("setup registers the package and leaves its launcher in place on repeat", async () => {
	await withSetup(async (setup, bin, globalDir) => {
		const link = path.join(bin, "omp");
		const unrelated = path.join(bin, "unrelated");
		await fs.symlink("elsewhere", unrelated);
		expect(await setup()).toBe(0);
		expect(await fs.realpath(link)).toBe(await fs.realpath(launcher));
		expect(await fs.realpath(path.join(globalDir, "node_modules/@oh-my-pi/pi-coding-agent"))).toBe(
			await fs.realpath(packageDir),
		);
		const { ino } = await fs.lstat(link);
		expect(await setup()).toBe(0);
		expect(await fs.realpath(link)).toBe(await fs.realpath(launcher));
		expect((await fs.lstat(link)).ino).toBe(ino);
		expect(await fs.readlink(unrelated)).toBe("elsewhere");
	});
});

posixTest("setup preserves a foreign executable or unrelated link named omp", async () => {
	await withSetup(async (setup, bin) => {
		const link = path.join(bin, "omp");
		const foreign = "#!/bin/sh\nexit 42\n";
		await fs.writeFile(link, foreign, { mode: 0o755 });
		expect(await setup()).toBe(1);
		expect((await fs.lstat(link)).isFile()).toBe(true);
		expect(await Bun.file(link).text()).toBe(foreign);
		await fs.unlink(link);
		await fs.symlink("missing-foreign-launcher", link);
		expect(await setup()).toBe(1);
		expect(await fs.readlink(link)).toBe("missing-foreign-launcher");
	});
});
