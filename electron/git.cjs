const crypto = require("node:crypto");
const fs = require("node:fs/promises");

const parseGitStatus = (output) => {
  const records = output.split("\0").filter(Boolean);
  const branchRecord = records.shift() ?? "";
  const branch = branchRecord.startsWith("## ") ? branchRecord.slice(3) : "No branch";
  const files = [];

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.length < 3) continue;
    const state = record.slice(0, 2);
    const untracked = state === "??";
    const conflicted = state.includes("U") || ["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(state);
    let originalPath;
    if (state.includes("R") || state.includes("C")) {
      originalPath = records[index + 1];
      index += 1;
    }
    files.push({
      path: record.slice(3),
      ...(originalPath ? { originalPath } : {}),
      state,
      staged: !untracked && state[0] !== " ",
      unstaged: untracked || state[1] !== " ",
      untracked,
      conflicted,
    });
  }

  return { branch, files };
};

const parseGitBranches = (output) => output.split(/\r?\n/).filter(Boolean).map((line) => {
  const [name, current, upstream = ""] = line.split("\t");
  return { name, current: current === "*", upstream };
});

const parseGitHistory = (output) => output
  .split("\x1e")
  .map((record) => record.replace(/^[\r\n]+|[\r\n]+$/g, ""))
  .filter(Boolean)
  .map((record) => {
    const [hash, shortHash, subject, author, date] = record.split("\0");
    return { hash, shortHash, subject, author, date };
  });

const getGitHunks = (diff) => {
  const lines = diff.split("\n");
  const firstHunk = lines.findIndex((line) => line.startsWith("@@ "));
  if (firstHunk < 0) return [];
  const header = lines.slice(0, firstHunk).join("\n");
  const hunks = [];
  let index = firstHunk;

  while (index < lines.length) {
    if (!lines[index].startsWith("@@ ")) {
      index += 1;
      continue;
    }
    const start = index;
    index += 1;
    while (index < lines.length && !lines[index].startsWith("@@ ")) index += 1;
    const text = lines.slice(start, index).join("\n");
    const patch = `${header}\n${text}\n`;
    hunks.push({
      index: hunks.length,
      header: lines[start],
      text,
      signature: crypto.createHash("sha256").update(patch).digest("hex"),
      patch,
    });
  }
  return hunks;
};

const validateRelativePath = (relativePath) => {
  if (typeof relativePath !== "string" || !relativePath.trim() ||
      relativePath.length > 4096 || relativePath.includes("\0")) {
    throw new Error("Choose a valid file inside the open workspace.");
  }
};

const validateCommitHash = (hash) => {
  if (typeof hash !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash)) {
    throw new Error("Choose a valid commit.");
  }
};

const createGitService = ({ runGit, runGitInput, resolvePath, toGitPath }) => {
  const getPath = async (relativePath) => {
    validateRelativePath(relativePath);
    const absolutePath = await resolvePath(relativePath);
    return { absolutePath, gitPath: toGitPath(absolutePath) };
  };

  const status = async () => {
    const { stdout } = await runGit(["status", "--porcelain=v1", "--branch", "--untracked-files=all", "-z"]);
    return parseGitStatus(stdout);
  };

  const branches = async () => {
    const { stdout } = await runGit([
      "branch",
      "--format=%(refname:short)%09%(HEAD)%09%(upstream:short)",
    ]);
    return parseGitBranches(stdout);
  };

  const validateBranchName = async (name) => {
    if (typeof name !== "string" || !name.trim() || name !== name.trim() ||
        name.length > 200 || name.startsWith("-") || name.includes("\0")) {
      throw new Error("Enter a valid branch name.");
    }
    await runGit(["check-ref-format", "--branch", name]);
    return name;
  };

  const diff = async (relativePath, staged = false) => {
    const { gitPath } = await getPath(relativePath);
    const args = ["diff", "--no-color", "--no-ext-diff"];
    if (staged) args.push("--cached");
    args.push("--", gitPath);
    const { stdout } = await runGit(args);
    return stdout;
  };

  const getHunks = async (relativePath, staged = false) => {
    const { gitPath } = await getPath(relativePath);
    const args = ["diff", "--no-color", "--no-ext-diff", "--unified=3"];
    if (staged) args.push("--cached");
    args.push("--", gitPath);
    const { stdout } = await runGit(args);
    const hunks = getGitHunks(stdout);
    return {
      diff: stdout,
      hunks: hunks.map(({ index, header, text, signature }) => ({
        index,
        header,
        text,
        signature,
      })),
    };
  };

  const applyHunk = async (relativePath, staged, index, signature, action) => {
    if (!Number.isInteger(index) || index < 0 ||
        typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature)) {
      throw new Error("Invalid Git hunk selection.");
    }
    const validOperation = action === "stage"
      ? !staged
      : action === "unstage"
        ? staged
        : action === "discard" && !staged;
    if (!validOperation) {
      throw new Error("Invalid Git hunk operation.");
    }

    const { gitPath } = await getPath(relativePath);
    const args = ["diff", "--no-color", "--no-ext-diff", "--unified=3"];
    if (staged) args.push("--cached");
    args.push("--", gitPath);
    const { stdout } = await runGit(args);
    const hunk = getGitHunks(stdout)[index];
    if (!hunk || hunk.signature !== signature) {
      throw new Error("This diff changed. Refresh it before applying the hunk.");
    }

    const applyArgs = ["apply"];
    if (action === "stage" || action === "unstage") applyArgs.push("--cached");
    if (action === "unstage" || action === "discard") applyArgs.push("--reverse");
    applyArgs.push("--whitespace=nowarn");
    await runGitInput(applyArgs, hunk.patch);
    return status();
  };

  const createBranch = async (name) => {
    const branchName = await validateBranchName(name);
    await runGit(["switch", "-c", branchName]);
    return { status: await status(), branches: await branches() };
  };

  const checkoutBranch = async (name) => {
    const branchName = await validateBranchName(name);
    const available = await branches();
    if (!available.some((branch) => branch.name === branchName)) {
      throw new Error(`Local branch "${branchName}" does not exist.`);
    }
    await runGit(["switch", branchName]);
    return { status: await status(), branches: await branches() };
  };

  const history = async (skip = 0) => {
    if (!Number.isInteger(skip) || skip < 0 || skip > 1000000) {
      throw new Error("Invalid commit-history page.");
    }
    const format = "%H%x00%h%x00%s%x00%an%x00%aI%x1e";
    const { stdout } = await runGit(["log", "-n", "50", `--skip=${skip}`, `--format=${format}`]);
    return parseGitHistory(stdout);
  };

  const showCommit = async (hash) => {
    validateCommitHash(hash);
    const { stdout } = await runGit(["show", "--format=fuller", "--no-ext-diff", hash, "--"]);
    return stdout;
  };

  const revertCommit = async (hash) => {
    validateCommitHash(hash);
    await runGit(["revert", "--no-edit", hash]);
    return status();
  };

  const discardFile = async (relativePath) => {
    const { absolutePath, gitPath } = await getPath(relativePath);
    const currentStatus = await status();
    const file = currentStatus.files.find((entry) => entry.path === gitPath);
    if (!file) throw new Error("This file has no Git changes to discard.");

    const removeWorkingFile = async () => {
      try {
        const info = await fs.lstat(absolutePath);
        if (info.isDirectory()) throw new Error("Discarding directories is not supported.");
        await fs.unlink(absolutePath);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    };

    if (file.untracked) {
      await removeWorkingFile();
      return status();
    }

    if (file.originalPath) {
      const original = await getPath(file.originalPath);
      await runGit(["rm", "--cached", "--force", "--ignore-unmatch", "--", gitPath]);
      await runGit([
        "restore",
        "--source=HEAD",
        "--staged",
        "--worktree",
        "--",
        original.gitPath,
      ]);
      await removeWorkingFile();
      return status();
    }

    const { stdout: headEntry } = await runGit(["ls-tree", "--name-only", "HEAD", "--", gitPath]);
    if (!headEntry.split(/\r?\n/).includes(gitPath)) {
      await runGit(["rm", "--cached", "--force", "--", gitPath]);
      await removeWorkingFile();
      return status();
    }

    await runGit(["restore", "--source=HEAD", "--staged", "--worktree", "--", gitPath]);
    return status();
  };

  const resolveConflict = async (relativePath, strategy) => {
    if (!["ours", "theirs", "mark"].includes(strategy)) {
      throw new Error("Choose ours, theirs, or mark the edited file as resolved.");
    }
    const { gitPath } = await getPath(relativePath);
    const currentStatus = await status();
    const file = currentStatus.files.find((entry) => entry.path === gitPath);
    if (!file?.conflicted) throw new Error("This file is not in a merge conflict.");
    if (strategy !== "mark") await runGit(["checkout", `--${strategy}`, "--", gitPath]);
    await runGit(["add", "--", gitPath]);
    return status();
  };

  return {
    status,
    branches,
    createBranch,
    checkoutBranch,
    history,
    showCommit,
    revertCommit,
    diff,
    getHunks,
    applyHunk,
    discardFile,
    resolveConflict,
  };
};

module.exports = {
  createGitService,
  getGitHunks,
  parseGitBranches,
  parseGitHistory,
  parseGitStatus,
};
