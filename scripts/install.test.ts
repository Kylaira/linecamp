// oxlint-disable effecttsgo/node-builtin-import -- Drives the real shell installer against a local release server.
import { PROJECT_REPOSITORY } from "@linecamp/contracts/homepage";
import * as HostProcess from "@linecamp/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const installer = NodePath.resolve(import.meta.dirname, "install.sh");
const revision = "a".repeat(40);

/** Stands in for the server program: records its arguments and sets up what the real one would. */
const program = (version: string) => `#!/bin/sh
echo "$*" >> "$HOME/calls"
[ "$1" = service ] || { echo "ran ${version} in $LINECAMP_HOME"; exit 0; }
mkdir -p "$LINECAMP_HOME/runtime/versions/${version}" "$LINECAMP_HOME/userdata" "$HOME/.config/systemd/user"
printf '{"pid":1,"origin":"%s"}' "$LINECAMP_RELEASE_URL/running/${version}" > "$LINECAMP_HOME/userdata/server-runtime.json"
cp "$0" "$LINECAMP_HOME/runtime/versions/${version}/linecamp"
echo unit > "$HOME/.config/systemd/user/linecamp.service"
printf '{\\n  "activeVersion": "${version}"\\n}\\n' > "$LINECAMP_HOME/runtime/service-state.json"
`;

const stubs = {
  uname: `#!/bin/sh\n[ "$1" = -s ] && echo Linux || echo x86_64\n`,
  systemctl: `#!/bin/sh\necho "systemctl $*" >> "$HOME/calls"\n`,
  sha256sum: `#!/bin/sh\nexec shasum -a 256 "$@"\n`,
  // macOS lacks Linux realpath -m. The fixture's missing paths are direct children of HOME.
  ...(HostProcess.Platform.defaultValue() === "darwin"
    ? { realpath: `#!/bin/sh\nif [ -d "$2" ]; then cd -P "$2" && pwd -P; else echo "$2"; fi\n` }
    : {}),
};

async function fixture() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "linecamp-install-"));
  const home = NodePath.join(root, "home");
  const bin = NodePath.join(root, "stubs");
  await NodeFSP.mkdir(home);
  await NodeFSP.mkdir(bin);
  for (const [name, source] of Object.entries(stubs)) {
    await NodeFSP.writeFile(NodePath.join(bin, name), source, { mode: 0o755 });
  }

  const files = new Map<string, string | Buffer>();
  const publish = async (version: string) => {
    const name = `lc-${version}-linux-x64`;
    await NodeFSP.mkdir(NodePath.join(root, name));
    await NodeFSP.writeFile(NodePath.join(root, name, "linecamp"), program(version), {
      mode: 0o755,
    });
    NodeChildProcess.execFileSync("tar", ["-czf", `${name}.tar.gz`, name], { cwd: root });
    const archive = await NodeFSP.readFile(NodePath.join(root, `${name}.tar.gz`));
    const checksum = NodeCrypto.createHash("sha256").update(archive).digest("hex");
    files.set(`/download/v${version}/${name}.tar.gz`, archive);
    files.set(`/download/v${version}/SHA256SUMS`, `${checksum}  ${name}.tar.gz\n`);
    files.set(`/download/v${version}/SOURCE_REVISION`, `${revision}\n`);
    files.set(
      `/running/${version}/.well-known/linecamp/environment`,
      JSON.stringify({ serverVersion: version }),
    );
    files.set("/latest", JSON.stringify({ id: 1, tag_name: `v${version}` }));
    return checksum;
  };

  const server = NodeHttp.createServer((request, response) => {
    const body = files.get(request.url ?? "");
    if (body === undefined) response.statusCode = 404;
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");

  const environment = {
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    LINECAMP_RELEASE_URL: `http://127.0.0.1:${address.port}`,
  };
  const run = (command: string, args: ReadonlyArray<string>) =>
    new Promise<{ code: number | null; output: string }>((resolve, reject) => {
      const child = NodeChildProcess.spawn(command, args, {
        env: environment,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, output }));
    });

  return {
    home,
    files,
    publish,
    install: (...args: ReadonlyArray<string>) => run("sh", [installer, ...args]),
    command: NodePath.join(home, ".local/bin/linecamp"),
    run,
    read: (path: string) => NodeFSP.readFile(NodePath.join(home, path), "utf8"),
    exists: (path: string) =>
      NodeFSP.access(NodePath.join(home, path)).then(
        () => true,
        () => false,
      ),
    write: async (path: string, content: string) => {
      const target = NodePath.join(home, path);
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
      await NodeFSP.writeFile(target, content);
    },
    [Symbol.asyncDispose]: async () => {
      server.close();
      await NodeFSP.rm(root, { recursive: true, force: true });
    },
  };
}

it("downloads from this project's own releases", async () => {
  expect(await NodeFSP.readFile(installer, "utf8")).toContain(`repo="${PROJECT_REPOSITORY}"`);
});

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("install.sh", () => {
  it("installs, updates, opens to the network, and removes itself but not the data", async () => {
    await using machine = await fixture();
    const first = await machine.publish("0.2.0");

    const installed = await machine.install();
    expect(installed.code, installed.output).toBe(0);
    expect(installed.output).toContain("0.2.0 is running");
    expect(installed.output).toContain(`${machine.command} pair`);
    expect(await machine.read("calls")).toMatch(
      new RegExp(
        `service install --local-archive \\S+ --sha256 ${first} --source-revision ${revision}\n`,
      ),
    );
    expect((await machine.run(machine.command, ["pair"])).output).toMatch(
      /^ran 0\.2\.0 in \S+\/home\/\.linecamp\n$/,
    );

    const calls = await machine.read("calls");
    const again = await machine.install();
    expect(again.output).toContain("0.2.0 is already installed");
    expect(await machine.read("calls")).toBe(calls);

    await machine.publish("0.3.0");
    expect((await machine.install("--lan")).code).toBe(0);
    expect((await machine.install("--lan")).code).toBe(0);
    expect(await machine.read("calls")).toContain("service upgrade --yes --local-archive");
    expect((await machine.run(machine.command, [])).output).toContain("ran 0.3.0");
    expect(await machine.read(".linecamp/service.env")).toBe("LINECAMP_LAN=true\n");
    expect((await machine.read("calls")).match(/systemctl --user restart/g)).toHaveLength(1);

    expect((await machine.install("--uninstall")).code).toBe(0);
    expect(await machine.exists(".local/bin/linecamp")).toBe(false);
    expect(await machine.exists(".config/systemd/user/linecamp.service")).toBe(false);
    expect(await machine.exists(".linecamp/service.env")).toBe(true);

    expect((await machine.install("0.2.0")).code).toBe(0);
    expect((await machine.run(machine.command, [])).output).toContain("ran 0.2.0");
  });

  it("replaces a test version with its release, and never goes back", async () => {
    await using machine = await fixture();
    await machine.publish("0.2.0-rc.1");
    expect((await machine.install()).code).toBe(0);
    await machine.publish("0.2.0");
    expect((await machine.install()).code).toBe(0);
    for (const older of ["0.2.0-rc.1", "0.1.9"]) {
      const result = await machine.install(older);
      expect(result.code).toBe(1);
      expect(result.output).toContain(`you have 0.2.0, which is newer than ${older}`);
    }
    expect((await machine.run(machine.command, [])).output).toContain("ran 0.2.0");
  });

  it("changes nothing when the download does not match its checksum", async () => {
    await using machine = await fixture();
    await machine.publish("0.2.0");
    machine.files.set("/download/v0.2.0/lc-0.2.0-linux-x64.tar.gz", "tampered");

    const result = await machine.install();
    expect(result.code).toBe(1);
    expect(result.output).toContain("checksum does not match");
    expect(await machine.exists("calls")).toBe(false);
    expect(await machine.exists(".local/bin/linecamp")).toBe(false);
  });

  it("never replaces a command it did not write", async () => {
    await using machine = await fixture();
    await machine.publish("0.2.0");
    await machine.write(".local/bin/linecamp", "#!/bin/sh\necho mine\n");

    const result = await machine.install();
    expect(result.code).toBe(1);
    expect(result.output).toContain("is not ours");
    await machine.install("--uninstall");
    expect(await machine.read(".local/bin/linecamp")).toBe("#!/bin/sh\necho mine\n");
  });
});
