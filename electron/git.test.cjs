const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const test = require("node:test");
const { createGitService } = require("./git.cjs");

const execFileAsync = promisify(execFile);

const createRepository = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "skyline-git-test-"));
  const execGit = async (args) => execFileAsync("git", ["--literal-pathspecs", ...args], { cwd: root, encoding: "utf8" });
  const runGit = (args) => execGit(args);
  const runGitInput = (args, input) => new Promise((resolve, reject) => {
    const child = spawn("git", ["--literal-pathspecs", ...args], { cwd: root, windowsHide: true });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      const result = {
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      };
      if (code === 0) resolve(result);
      else reject(new Error(result.stderr || `Git exited with code ${code}.`));
    });
    child.stdin.end(input);
  });
  const resolvePath = async (relativePath) => {
    const absolutePath = path.resolve(root, relativePath);
    const relative = path.relative(root, absolutePath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("Requested path is outside the test repository.");
    }
    return absolutePath;
  };
  const service = createGitService({
    runGit,
    runGitInput,
    resolvePath,
    toGitPath: (absolutePath) => path.relative(root, absolutePath).split(path.sep).join("/"),
  });

  await execGit(["init", "-b", "main"]);
  await execGit(["config", "user.name", "Skyline Test"]);
  await execGit(["config", "user.email", "skyline@example.test"]);
  await fs.writeFile(path.join(root, "sample.txt"), Array.from(
    { length: 20 },
    (_, index) => `line ${index + 1}`,
  ).join("\n") + "\n");
  await execGit(["add", "--", "sample.txt"]);
  await execGit(["commit", "-m", "Initial commit"]);

  return {
    root,
    service,
    execGit,
    close: () => fs.rm(root, { recursive: true, force: true }),
  };
};

test("branch creation and checkout preserve local branch state", async (t) => {
  const repo = await createRepository();
  t.after(repo.close);

  const created = await repo.service.createBranch("feature/source-control");
  assert.equal(created.status.branch, "feature/source-control");
  assert.ok(created.branches.some((branch) => branch.name === "feature/source-control" && branch.current));

  const checkedOut = await repo.service.checkoutBranch("main");
  assert.equal(checkedOut.status.branch, "main");
  await assert.rejects(repo.service.createBranch("--invalid"), /valid branch name/);
});

test("history shows commits and revert creates a safe inverse commit", async (t) => {
  const repo = await createRepository();
  t.after(repo.close);
  await fs.appendFile(path.join(repo.root, "sample.txt"), "new committed line\n");
  await repo.execGit(["add", "--", "sample.txt"]);
  await repo.execGit(["commit", "-m", "Add a line"]);

  const history = await repo.service.history();
  const [latest] = history;
  assert.equal(history.length, 2);
  assert.ok(history.every((commit) => /^[a-f0-9]{40,64}$/i.test(commit.hash)));
  assert.equal(latest.subject, "Add a line");
  assert.match(await repo.service.showCommit(latest.hash), /new committed line/);
  assert.equal((await repo.service.history(1))[0].subject, "Initial commit");
  await assert.rejects(repo.service.history(-1), /Invalid commit-history page/);

  const state = await repo.service.revertCommit(latest.hash);
  assert.equal(state.files.length, 0);
  assert.doesNotMatch(await fs.readFile(path.join(repo.root, "sample.txt"), "utf8"), /new committed line/);
  await assert.rejects(repo.service.revertCommit("--all"), /valid commit/);
});

test("selected hunks can be staged, unstaged, and discarded without touching neighboring hunks", async (t) => {
  const repo = await createRepository();
  t.after(repo.close);
  const filePath = path.join(repo.root, "sample.txt");
  const original = await fs.readFile(filePath, "utf8");
  const changed = original
    .replace("line 2\n", "changed line 2\n")
    .replace("line 18\n", "changed line 18\n");
  await fs.writeFile(filePath, changed);

  const { hunks } = await repo.service.getHunks("sample.txt");
  assert.equal(hunks.length, 2);
  await repo.service.applyHunk("sample.txt", false, 0, hunks[0].signature, "stage");
  assert.match((await repo.execGit(["diff", "--cached", "--", "sample.txt"])).stdout, /changed line 2/);
  assert.doesNotMatch((await repo.execGit(["diff", "--cached", "--", "sample.txt"])).stdout, /changed line 18/);
  assert.match((await repo.execGit(["diff", "--", "sample.txt"])).stdout, /changed line 18/);

  const stagedHunks = await repo.service.getHunks("sample.txt", true);
  await repo.service.applyHunk("sample.txt", true, 0, stagedHunks.hunks[0].signature, "unstage");
  assert.equal((await repo.execGit(["diff", "--cached", "--", "sample.txt"])).stdout, "");

  const unstagedHunks = await repo.service.getHunks("sample.txt");
  await repo.service.applyHunk("sample.txt", false, 0, unstagedHunks.hunks[0].signature, "discard");
  while (true) {
    const remainingHunks = await repo.service.getHunks("sample.txt");
    if (!remainingHunks.hunks.length) break;
    await repo.service.applyHunk(
      "sample.txt",
      false,
      0,
      remainingHunks.hunks[0].signature,
      "discard",
    );
  }
  assert.equal((await fs.readFile(filePath, "utf8")).replace(/\r\n/g, "\n"), original);
  await assert.rejects(
    repo.service.applyHunk("sample.txt", false, 0, hunks[0].signature, "stage"),
    /diff changed/i,
  );
});

test("discard restores tracked files and removes untracked files", async (t) => {
  const repo = await createRepository();
  t.after(repo.close);
  const trackedPath = path.join(repo.root, "sample.txt");
  await fs.appendFile(trackedPath, "discard me\n");
  await fs.writeFile(path.join(repo.root, "untracked.txt"), "remove me\n");

  await repo.service.discardFile("sample.txt");
  await repo.service.discardFile("untracked.txt");

  assert.doesNotMatch(await fs.readFile(trackedPath, "utf8"), /discard me/);
  await assert.rejects(fs.stat(path.join(repo.root, "untracked.txt")), { code: "ENOENT" });
  assert.equal((await repo.service.status()).files.length, 0);
  const restoredContents = await fs.readFile(trackedPath, "utf8");

  const addedPath = path.join(repo.root, "staged-addition.txt");
  await fs.writeFile(addedPath, "new file\n");
  await repo.execGit(["add", "--", "staged-addition.txt"]);
  await repo.service.discardFile("staged-addition.txt");
  await assert.rejects(fs.stat(addedPath), { code: "ENOENT" });

  await repo.execGit(["mv", "sample.txt", "renamed.txt"]);
  await repo.service.discardFile("renamed.txt");
  assert.equal((await repo.service.status()).files.length, 0);
  assert.equal(await fs.readFile(trackedPath, "utf8"), restoredContents);
});

test("Git file operations treat workspace paths literally", async (t) => {
  const repo = await createRepository();
  t.after(repo.close);
  await fs.writeFile(path.join(repo.root, "a[1].txt"), "target original\n");
  await fs.writeFile(path.join(repo.root, "a1.txt"), "sibling original\n");
  await repo.execGit(["add", "--", "a[1].txt", "a1.txt"]);
  await repo.execGit(["commit", "-m", "Add pathspec fixtures"]);
  await fs.writeFile(path.join(repo.root, "a[1].txt"), "target changed\n");
  await fs.writeFile(path.join(repo.root, "a1.txt"), "sibling changed\n");

  const { diff } = await repo.service.getHunks("a[1].txt");
  assert.match(diff, /target changed/);
  assert.doesNotMatch(diff, /sibling changed/);
  await repo.service.discardFile("a[1].txt");

  assert.equal((await fs.readFile(path.join(repo.root, "a[1].txt"), "utf8")).replace(/\r\n/g, "\n"), "target original\n");
  assert.equal((await fs.readFile(path.join(repo.root, "a1.txt"), "utf8")).replace(/\r\n/g, "\n"), "sibling changed\n");
});

test("merge conflicts can be resolved with a selected side and staged", async (t) => {
  const repo = await createRepository();
  t.after(repo.close);
  const filePath = path.join(repo.root, "conflict.txt");
  await fs.writeFile(filePath, "base\n");
  await repo.execGit(["add", "--", "conflict.txt"]);
  await repo.execGit(["commit", "-m", "Add conflict fixture"]);
  await repo.service.createBranch("feature/conflict");
  await fs.writeFile(filePath, "theirs\n");
  await repo.execGit(["commit", "-am", "Change on feature"]);
  await repo.service.checkoutBranch("main");
  await fs.writeFile(filePath, "ours\n");
  await repo.execGit(["commit", "-am", "Change on main"]);
  await assert.rejects(repo.execGit(["merge", "feature/conflict"]));

  const conflicted = await repo.service.status();
  assert.equal(conflicted.files.find((file) => file.path === "conflict.txt").conflicted, true);
  await assert.rejects(repo.service.resolveConflict("sample.txt", "ours"), /not in a merge conflict/);
  const resolved = await repo.service.resolveConflict("conflict.txt", "theirs");

  assert.equal((await fs.readFile(filePath, "utf8")).replace(/\r\n/g, "\n"), "theirs\n");
  assert.equal(resolved.files.find((file) => file.path === "conflict.txt").conflicted, false);
  assert.equal(resolved.files.find((file) => file.path === "conflict.txt").staged, true);
});
