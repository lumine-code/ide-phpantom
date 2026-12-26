const { describe, before, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createGithubFetch } = require("../../spec/helpers/github-fetch");
const { LiveLspClient } = require("../../spec/helpers/live-lsp-client");
const { createProject, removeProject } = require("../../spec/helpers/project");
const exercise = require("../../spec/helpers/exercise-server");
const { findOnPath } = require("../../spec/helpers/server-resolver");

describe("ide-phpantom real PHPantom protocol", () => {
  let serverPath, fixture, client, adapter, edge;
  before(
    async () => {
      serverPath = process.env.PHPANTOM_PATH || (await findOnPath("phpantom_lsp"));
      if (process.env.REQUIRE_PHPANTOM && !serverPath)
        throw new Error("CI requires a native PHPantom executable.");
    },
    { timeout: 60000 },
  );

  beforeEach(
    async () => {
      if (!serverPath) return;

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
    },
    { timeout: 60000 },
  );
  afterEach(
    async () => {
      if (!fixture) return;
      await client.stop();
      edge.dispose();
      lumine.config.unset("ide-phpantom.serverPath");
      await lumine.packages.deactivatePackage("ide-phpantom");
      removeProject(fixture.rootPath);
    },
    { timeout: 60000 },
  );
  const start = async () => {
    const result = await client.start();
    assert.equal(result.serverInfo.version, process.env.PHPANTOM_VERSION || "0.11.1");
    await exercise.openProject(client, fixture);
  };
  it(
    "reports and clears actual pull diagnostics after a document edit",
    { timeout: 60000 },
    async (t) => {
      if (!serverPath) return t.skip("PHPantom is not available.");
      await start();
      await exercise.diagnostics(client, fixture);
    },
  );
  it(
    "resolves completion documentation, UTF-16 hover, signatures and embedded PHP stubs",
    { timeout: 60000 },
    async (t) => {
      if (!serverPath) return t.skip("PHPantom is not available.");
      await start();
      await exercise.intelligence(client, fixture);
    },
  );
  it(
    "finds all contract references and renames interface, implementation and Unicode invocation together",
    { timeout: 60000 },
    async (t) => {
      if (!serverPath) return t.skip("PHPantom is not available.");
      await start();
      await exercise.navigationAndRename(client, fixture);
    },
  );
  it(
    "follows the native prototype chain before renaming every parent and implementation",
    { timeout: 60000 },
    async (t) => {
      if (!serverPath) return t.skip("PHPantom is not available.");
      await start();
      await exercise.chainRename(client, fixture);
    },
  );
  it(
    "refuses partial renames of independent interface contracts from calls and both declarations",
    { timeout: 60000 },
    async (t) => {
      if (!serverPath) return t.skip("PHPantom is not available.");
      await start();
      await exercise.ambiguousRename(client, fixture);
    },
  );
  it(
    "returns symbols and formats native PHP plus mixed HTML without changing markup",
    { timeout: 60000 },
    async (t) => {
      if (!serverPath) return t.skip("PHPantom is not available.");
      await start();
      await exercise.symbolsAndFormat(client, fixture);
    },
  );
  it(
    "resolves usable implementation edits, parameter hints and full semantic tokens",
    { timeout: 60000 },
    async (t) => {
      if (!serverPath) return t.skip("PHPantom is not available.");
      await start();
      await exercise.actionsHintsAndTokens(client, fixture);
    },
  );
  it(
    "serves dynamic type hierarchies, executable prototype lenses, folding, selections and links",
    { timeout: 60000 },
    async (t) => {
      if (!serverPath) return t.skip("PHPantom is not available.");
      await start();
      await exercise.hierarchyAndProtocol(client, fixture);
    },
  );
  it(
    "installs the official verified native archive through the hub and launches the managed copy",
    {
      timeout: 60000,
      skip:
        !process.env.CI &&
        !process.env.REQUIRE_PHPANTOM &&
        process.env.LUMINE_TEST_MANAGED_INSTALL !== "1" &&
        "Set LUMINE_TEST_MANAGED_INSTALL=1 to download and install the PHPantom archive.",
    },
    async (t) => {
      if (!serverPath) return t.skip("PHPantom is not available.");
      const packagePath = (await lumine.packages.loadPackage("ide")).path;
      const ManagedServers = require(path.join(packagePath, "lib", "managed-servers"));
      const Manager = require(path.join(packagePath, "lib", "language-server-manager"));
      const manager = new Manager();
      t.mock.method(manager, "reattachAll", async () => {});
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
        assert.equal(record.version, process.env.PHPANTOM_VERSION || "0.11.1");
        const installed = managed.installFor(adapter);
        assert.equal(fs.statSync(installed.binaryPath).isFile(), true);
        lumine.config.set("ide-phpantom.serverPath", "");
        await client.start(installed);
        await exercise.openProject(client, fixture);
        await exercise.navigationAndRename(client, fixture);
        await exercise.symbolsAndFormat(client, fixture);
      } finally {
        await client.stop();
        await manager.deactivate();
      }
    },
  );
});
