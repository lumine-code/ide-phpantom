const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { resolver, serverContext, installContext } = require("../../spec/helpers/server-resolver");
const fs = require("node:fs");
const path = require("node:path");
const { createProject, removeProject } = require("../../spec/helpers/project");

describe("ide-phpantom executable discovery and managed installs", () => {
  let fixture, server;
  beforeEach(async () => {
    fixture = createProject();
    await lumine.packages.activatePackage("ide-phpantom");
    server = require("../../lib/server");
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("ide-phpantom");
    removeProject(fixture.rootPath);
  });
  it("prefers an explicit executable over a managed copy and PATH", async (t) => {
    t.mock.method(server, "probeServer", async () => "0.10.0");
    const launch = await server.resolveServer(
      serverContext({
        managedServer: {
          binaryPath: path.join(fixture.rootPath, "missing"),
        },
      }),
      process.execPath,
    );
    assert.equal(launch.command, process.execPath);
    assert.deepEqual(launch.args, ["--stdio"]);
    assert.equal(launch.version, "0.10.0");
  });
  it("launches a managed executable before consulting PATH", async (t) => {
    t.mock.method(server, "probeServer", async () => "0.10.0");
    assert.equal(
      (
        await server.resolveServer(
          serverContext({ managedServer: { binaryPath: process.execPath } }),
          "",
        )
      ).command,
      process.execPath,
    );
  });
  it("refuses missing paths and directories before launching", async () => {
    await assert.rejects(
      server.resolveServer(serverContext(), path.join(fixture.rootPath, "missing")),
    );
    await assert.rejects(server.resolveServer(serverContext(), fixture.rootPath), {
      message: /must name a file/,
    });
  });
  it("returns null when no executable is installed", async (t) => {
    t.mock.method(resolver, "select", async () => null);
    assert.equal(await server.resolveServer(serverContext(), ""), null);
  });
  it("uses exact official archive names for every supported platform", () => {
    for (const [platform, arch, target] of [
      ["win32", "x64", "x86_64-pc-windows-msvc"],
      ["win32", "arm64", "aarch64-pc-windows-msvc"],
      ["darwin", "x64", "x86_64-apple-darwin"],
      ["darwin", "arm64", "aarch64-apple-darwin"],
      ["linux", "x64", "x86_64-unknown-linux-gnu"],
      ["linux", "arm64", "aarch64-unknown-linux-gnu"],
    ])
      assert.equal(
        server.assetFor({ platform, arch }),
        `phpantom_lsp-${target}.${platform === "win32" ? "zip" : "tar.gz"}`,
      );
    assert.equal(server.assetFor({ platform: "linux", arch: "arm" }), null);
  });
  it("passes the published SHA256 to extraction and makes the native file executable", async () => {
    const target = { platform: "linux", arch: "x64" },
      digest = `sha256:${"a".repeat(64)}`;
    const api = {
      githubReleaseByTag: mock.fn(
        (
          (value) => async () =>
            value
        )({
          version: "0.10.0",
          assets: [
            { name: server.assetFor(target), url: "https://example.com/server.tar.gz", digest },
          ],
        }),
      ),
      downloadFile: mock.fn(async (_url, directory) =>
        fs.writeFileSync(path.join(directory, "phpantom_lsp"), "server"),
      ),
      makeFileExecutable: mock.fn(async () => {}),
      setServerInstallationStatus() {},
    };
    const installed = await server.installServer(
      installContext({ storagePath: fixture.rootPath, version: "0.10.0", api }),
      target,
    );
    assert.ok(
      api.githubReleaseByTag.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, ["PHPantom-dev/phpantom_lsp", "0.10.0"]),
      ),
    );
    assert.deepEqual(api.downloadFile.mock.calls.at(-1).arguments[2], { type: "gzip-tar", digest });
    assert.ok(
      api.makeFileExecutable.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [path.join(fixture.rootPath, "phpantom_lsp")]),
      ),
    );
    assert.deepEqual(installed, { version: "0.10.0", binary: "phpantom_lsp" });
  });
  it("refuses unsupported platforms, absent assets and missing digests before downloading", async () => {
    const api = {
      latestGithubRelease: async () => ({ version: "0.10.0", assets: [] }),
      downloadFile: mock.fn(),
      setServerInstallationStatus() {},
    };
    await assert.rejects(
      server.installServer(installContext({ storagePath: fixture.rootPath, api }), {
        platform: "linux",
        arch: "arm",
      }),
      { message: /no managed build/ },
    );
    await assert.rejects(
      server.installServer(installContext({ storagePath: fixture.rootPath, api }), {
        platform: "linux",
        arch: "x64",
      }),
      { message: /no phpantom/ },
    );
    api.latestGithubRelease = async () => ({
      version: "0.10.0",
      assets: [
        {
          name: server.assetFor({ platform: "linux", arch: "x64" }),
          url: "https://example.com/server",
        },
      ],
    });
    await assert.rejects(
      server.installServer(installContext({ storagePath: fixture.rootPath, api }), {
        platform: "linux",
        arch: "x64",
      }),
      { message: /SHA-256/ },
    );
    assert.equal(api.downloadFile.mock.callCount(), 0);
  });
});

describe("ide-phpantom service lifecycle", () => {
  let main, adapter, edge, cleanup;
  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("ide-phpantom")).mainModule;
    cleanup = mock.fn();
    edge = main.consumeIde({
      registerAdapter(value) {
        adapter = value;
        return { dispose: cleanup };
      },
    });
  });
  afterEach(async () => {
    edge.dispose();
    lumine.config.unset("ide-phpantom.serverPath");
    await lumine.packages.deactivatePackage("ide-phpantom");
  });
  it("serves PHP and mixed PHP grammars through one project-root adapter", () => {
    assert.deepEqual(adapter.grammarScopes, ["text.html.php", "source.php"]);
    assert.equal(adapter.languageId, "php");
    assert.equal(adapter.sessionScope, "project-root");
    assert.deepEqual(adapter.restartKeyPaths, ["ide-phpantom.serverPath"]);
  });
  it("returns cleanup for its exact consumed-service edge", () => {
    edge.dispose();
    assert.notEqual(cleanup.mock.callCount(), 0);
  });
  it("keeps independent provider edges independent", () => {
    const secondCleanup = mock.fn(),
      second = main.consumeIde({
        registerAdapter() {
          return { dispose: secondCleanup };
        },
      });
    edge.dispose();
    assert.equal(secondCleanup.mock.callCount(), 0);
    second.dispose();
    assert.notEqual(secondCleanup.mock.callCount(), 0);
  });
  it("reacquires the module generation after unload", async () => {
    const packagePath = lumine.packages.getActivePackage("ide-phpantom").path;
    await lumine.packages.deactivatePackage("ide-phpantom");
    await lumine.packages.unloadPackage("ide-phpantom");
    await lumine.packages.loadPackage(packagePath);
    const current = (await lumine.packages.activatePackage("ide-phpantom")).mainModule;
    assert.notEqual(current, main);
    assert.equal(current.provideBackgroundTips().packageName, "ide-phpantom");
  });
  it("leaves composer and project server settings authoritative", () => {
    assert.equal(adapter.getSettings, undefined);
    assert.equal(adapter.getInitializationOptions, undefined);
    assert.equal(
      require("../../package.json").configSchema.features.properties.callHierarchy,
      undefined,
    );
    assert.equal(main.provideBackgroundTips().tips.length, 1);
  });
  it("reports a missing server through the shared client", async (t) => {
    t.mock.method(require("../../lib/server"), "resolveServer", async () => null);
    let value;
    const missing = mock.fn(),
      registration = main.consumeIde({
        registerAdapter(v) {
          value = v;
          return { dispose() {} };
        },
        reportMissingServer: missing,
      });
    try {
      assert.equal(await value.resolveServer(serverContext({ rootPath: "/project" })), null);
      assert.equal(missing.mock.calls.at(-1).arguments[0], "ide-phpantom");
    } finally {
      registration.dispose();
    }
  });
});

describe("ide-phpantom canonical rename targets", () => {
  let fixture, adapter, edge;
  beforeEach(async () => {
    fixture = createProject();
    const main = (await lumine.packages.activatePackage("ide-phpantom")).mainModule;
    edge = main.consumeIde({
      registerAdapter(value) {
        adapter = value;
        return { dispose() {} };
      },
    });
  });
  afterEach(async () => {
    edge.dispose();
    await lumine.packages.deactivatePackage("ide-phpantom");
    removeProject(fixture.rootPath);
  });
  const session = (version, request) => ({
    rootPath: fixture.rootPath,
    serverInfo: { version },
    launch: { version },
    canExecuteCommand: (command) => command === "phpantom.navigateToPrototype",
    request,
  });
  const protocol = (prototypeUri, title = "localized prototype label") => {
    const type = (key) => ({
      name: key === "greeter" ? "Greeter" : "Named",
      kind: key === "greeter" ? 5 : 11,
      uri: fixture.uris[key],
      selectionRange: {
        start: { line: 2, character: key === "greeter" ? 6 : 10 },
        end: { line: 2, character: key === "greeter" ? 13 : 15 },
      },
    });
    return async (method, params) => {
      const key =
        params.textDocument?.uri === fixture.uris.greeter
          ? "greeter"
          : params.textDocument?.uri === fixture.uris.named
            ? "named"
            : null;
      if (method === "textDocument/documentSymbol")
        return key
          ? [
              {
                ...type(key),
                range: {
                  start: { line: 2, character: 0 },
                  end: { line: key === "greeter" ? 5 : 2, character: key === "greeter" ? 1 : 66 },
                },
                children: [
                  {
                    name: "greeting",
                    kind: 6,
                    selectionRange: {
                      start: {
                        line: key === "greeter" ? 4 : 2,
                        character: key === "greeter" ? 16 : 34,
                      },
                      end: {
                        line: key === "greeter" ? 4 : 2,
                        character: key === "greeter" ? 24 : 42,
                      },
                    },
                  },
                ],
              },
            ]
          : [];
      if (method === "textDocument/prepareTypeHierarchy") return [type(key)];
      if (method === "typeHierarchy/supertypes")
        return params.item.uri === fixture.uris.greeter ? [type("named")] : [];
      if (method === "typeHierarchy/subtypes")
        return params.item.uri === fixture.uris.named ? [type("greeter")] : [];
      if (method === "textDocument/codeLens")
        return key === "greeter"
          ? [
              {
                range: { start: { line: 4, character: 0 } },
                command: {
                  title,
                  command: "phpantom.navigateToPrototype",
                  arguments: [prototypeUri, { line: 2, character: 34 }],
                },
              },
            ]
          : null;
      if (method === "textDocument/definition")
        return { uri: fixture.uris.greeter, range: { start: { line: 4, character: 16 } } };
      throw new Error(`Unexpected protocol request ${method}`);
    };
  };
  it("leaves other versions untouched without querying a prototype", async () => {
    const request = mock.fn();
    for (const version of ["0.9.0", "0.12.0", "1.0.0", "", undefined])
      assert.equal(
        await adapter.resolveRenameTarget(
          { uri: fixture.uris.main, position: { line: 3, character: 34 } },
          { session: session(version, request) },
        ),
        undefined,
      );
    assert.equal(request.mock.callCount(), 0);
  });
  for (const version of ["0.10.0", "0.11.0", "0.11.1", "0.11.1+native"])
    it(`follows canonical prototype arguments in PHPantom ${version} independently of its label`, async () => {
      const request = protocol(fixture.uris.named);
      assert.deepEqual(
        await adapter.resolveRenameTarget(
          { uri: fixture.uris.main, position: { line: 3, character: 34 } },
          { session: session(version, request) },
        ),
        { uri: fixture.uris.named, position: { line: 2, character: 34 } },
      );
    });
  it("uses the probed release when initialize omits the server version", async () => {
    const request = protocol(fixture.uris.named);
    const current = session("0.11.1", request);
    delete current.serverInfo;
    assert.deepEqual(
      await adapter.resolveRenameTarget(
        { uri: fixture.uris.main, position: { line: 3, character: 34 } },
        { session: current },
      ),
      { uri: fixture.uris.named, position: { line: 2, character: 34 } },
    );
  });
  it("refuses external prototypes before returning an incomplete project rename", async () => {
    const external = require("node:url").pathToFileURL(
      path.join(path.dirname(fixture.rootPath), "external.php"),
    ).href;
    const request = protocol(external);
    await assert.rejects(
      adapter.resolveRenameTarget(
        { uri: fixture.uris.greeter, position: { line: 4, character: 18 } },
        { session: session("0.10.0", request) },
      ),
      { message: /external/ },
    );
  });
});
