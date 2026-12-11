const fs = require("node:fs");
const path = require("node:path");
const { createGithubFetch } = require("./helpers/github-fetch");
const { LiveLspClient } = require("./helpers/live-lsp-client");
const { createProject, removeProject } = require("./helpers/project");
const exercise = require("./helpers/exercise-server");
const { findOnPath } = require("./helpers/server-resolver");

describe("ide-phpantom real PHPantom protocol", () => {
  let serverPath, fixture, client, adapter, edge, timeout;
  beforeAll(async () => {
    timeout = jasmine.DEFAULT_TIMEOUT_INTERVAL;
    jasmine.DEFAULT_TIMEOUT_INTERVAL = 60000;
    serverPath = process.env.PHPANTOM_PATH || (await findOnPath("phpantom_lsp"));
    if (process.env.REQUIRE_PHPANTOM && !serverPath)
      throw new Error("CI requires a native PHPantom executable.");
  });
  afterAll(() => {
    jasmine.DEFAULT_TIMEOUT_INTERVAL = timeout;
  });
  beforeEach(async () => {
    if (!serverPath) pending("PHPantom is not available.");
    jasmine.useRealClock();
    fixture = createProject();
    const main = (await lumine.packages.activatePackage("ide-phpantom")).mainModule;
    lumine.config.set("ide-phpantom.serverPath", serverPath);
    edge = main.consumeIde({
      registerAdapter(value) {
        adapter = value;
        client = new LiveLspClient(value, fixture.rootPath);
        return { dispose() {} };
      },
    });
  });
  afterEach(async () => {
    if (!fixture) return;
    await client.stop();
    edge.dispose();
    lumine.config.unset("ide-phpantom.serverPath");
    await lumine.packages.deactivatePackage("ide-phpantom");
    removeProject(fixture.rootPath);
  });
  const start = async () => {
    const result = await client.start();
    expect(result.serverInfo.version).toBe(process.env.PHPANTOM_VERSION || "0.11.1");
    await exercise.openProject(client, fixture);
  };
  it("reports and clears actual pull diagnostics after a document edit", async () => {
    await start();
    await exercise.diagnostics(client, fixture);
  });
  it("resolves completion documentation, UTF-16 hover, signatures and embedded PHP stubs", async () => {
    await start();
    await exercise.intelligence(client, fixture);
  });
  it("finds all contract references and renames interface, implementation and Unicode invocation together", async () => {
    await start();
    await exercise.navigationAndRename(client, fixture);
  });
  it("follows the native prototype chain before renaming every parent and implementation", async () => {
    await start();
    await exercise.chainRename(client, fixture);
  });
  it("refuses partial renames of independent interface contracts from calls and both declarations", async () => {
    await start();
    await exercise.ambiguousRename(client, fixture);
  });
  it("returns symbols and formats native PHP plus mixed HTML without changing markup", async () => {
    await start();
    await exercise.symbolsAndFormat(client, fixture);
  });
  it("resolves usable implementation edits, parameter hints and full semantic tokens", async () => {
    await start();
    await exercise.actionsHintsAndTokens(client, fixture);
  });
  it("serves dynamic type hierarchies, executable prototype lenses, folding, selections and links", async () => {
    await start();
    await exercise.hierarchyAndProtocol(client, fixture);
  });
  it("installs the official verified native archive through the hub and launches the managed copy", async () => {
    const packagePath = (await lumine.packages.loadPackage("ide")).path;
    const ManagedServers = require(path.join(packagePath, "lib", "managed-servers"));
    const Manager = require(path.join(packagePath, "lib", "language-server-manager"));
    const manager = new Manager();
    spyOn(manager, "reattachAll").and.resolveTo();
    const managed = new ManagedServers(manager, {
      storageRoot: path.join(fixture.rootPath, "managed"),
      fetchUrl: createGithubFetch({ token: process.env.LUMINE_TEST_GITHUB_TOKEN }),
    });
    manager.setManagedServers(managed);
    manager.registerAdapter(adapter);
    try {
      const record = await managed.install(adapter.id, {
        version: process.env.PHPANTOM_VERSION || "0.11.1",
      });
      expect(record.version).toBe(process.env.PHPANTOM_VERSION || "0.11.1");
      const installed = managed.installFor(adapter);
      expect(fs.statSync(installed.binaryPath).isFile()).toBe(true);
      lumine.config.set("ide-phpantom.serverPath", "");
      await client.start(installed);
      await exercise.openProject(client, fixture);
      await exercise.navigationAndRename(client, fixture);
      await exercise.symbolsAndFormat(client, fixture);
    } finally {
      await client.stop();
      await manager.deactivate();
    }
  });
});
