interface WorkspaceTreeNode {
  name: string;
  path: string;
  type: "directory" | "file";
  children?: WorkspaceTreeNode[];
}

interface SkylineWorkspace {
  root: string;
  name: string;
  tree: WorkspaceTreeNode[];
  recent: string[];
}

interface SkylineEditorSettings {
  fontSize: number;
  tabSize: 2 | 4 | 8;
  minimap: boolean;
  wordWrap: boolean;
}

interface SkylineFile {
  content: string;
  modifiedAt: number;
  version: string;
}

interface SkylineGitFile {
  path: string;
  originalPath?: string;
  state: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
}

interface SkylineGitState {
  branch: string;
  files: SkylineGitFile[];
}

interface SkylineGitBranch {
  name: string;
  current: boolean;
  upstream: string;
}

interface SkylineGitCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
}

interface SkylineGitHunk {
  index: number;
  header: string;
  text: string;
  signature: string;
}

interface SkylineExtension {
  id: string;
  namespace: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  publisher: string;
  enabled?: boolean;
  trusted?: boolean;
  webEntrypoint?: string | null;
  installedAt?: string;
  packagePath?: string;
  downloadCount?: number;
}

interface SkylineExtensionCommand {
  extensionId: string;
  command: string;
  title: string;
}

interface SkylineBridge {
  checkForUpdate(): Promise<{ supported: boolean }>;
  onUpdateEvent(callback: (update: {
    type: "checking" | "available" | "not-available" | "progress" | "downloaded" | "error";
    version?: string;
    percent?: number;
    transferred?: number;
    total?: number;
    message?: string;
  }) => void): () => void;
  openWorkspace(): Promise<SkylineWorkspace | null>;
  refreshWorkspace(): Promise<{ tree: WorkspaceTreeNode[] }>;
  recentWorkspaces(): Promise<string[]>;
  openRecentWorkspace(path: string): Promise<SkylineWorkspace>;
  restoreWorkspace(): Promise<SkylineWorkspace | null>;
  listExtensions(): Promise<SkylineExtension[]>;
  listExtensionCommands(): Promise<SkylineExtensionCommand[]>;
  searchExtensions(query: string): Promise<SkylineExtension[]>;
  installExtension(namespace: string, name: string, version: string): Promise<SkylineExtension[]>;
  uninstallExtension(namespace: string, name: string): Promise<SkylineExtension[]>;
  activateExtension(namespace: string, name: string): Promise<SkylineExtension[]>;
  disableExtension(namespace: string, name: string): Promise<SkylineExtension[]>;
  runExtensionCommand(extensionId: string, command: string): Promise<{ running: boolean }>;
  onExtensionRuntimeEvent(callback: (message: SkylineExtensionRuntimeEvent) => void): () => void;
  getAgentModels(): Promise<Array<{ name: string }>>;
  chatWithAgent(model: string, messages: SkylineAgentMessage[]): Promise<{
    messages: SkylineAgentMessage[];
    text: string;
    pendingEdit: SkylineAgentEditProposal | null;
  }>;
  createAgentFile(relativePath: string, content: string): Promise<{
    path: string;
    modifiedAt: number;
    version: string;
  }>;
  applyAgentEdit(relativePath: string, content: string, expectedVersion: string): Promise<{
    path: string;
    modifiedAt: number;
    version: string;
  }>;
  getWorkspaceEditorSettings(root: string): Promise<Partial<SkylineEditorSettings> | null>;
  setWorkspaceEditorSettings(root: string, settings: SkylineEditorSettings): Promise<SkylineEditorSettings>;
  readFile(path: string): Promise<SkylineFile>;
  saveFile(path: string, content: string, expectedVersion: string): Promise<Pick<SkylineFile, "modifiedAt" | "version">>;
  createEntry(path: string, type: "file" | "directory"): Promise<{ tree: WorkspaceTreeNode[] }>;
  searchWorkspace(query: string): Promise<Array<{ path: string; line: number; preview: string }>>;
  gitStatus(): Promise<SkylineGitState>;
  gitStage(path: string): Promise<SkylineGitState>;
  gitUnstage(path: string): Promise<SkylineGitState>;
  gitCommit(message: string): Promise<SkylineGitState>;
  gitDiff(path: string, staged: boolean): Promise<string>;
  gitBranches(): Promise<SkylineGitBranch[]>;
  gitCreateBranch(name: string): Promise<{ status: SkylineGitState; branches: SkylineGitBranch[] }>;
  gitCheckoutBranch(name: string): Promise<{ status: SkylineGitState; branches: SkylineGitBranch[] }>;
  gitHistory(skip?: number): Promise<SkylineGitCommit[]>;
  gitShowCommit(hash: string): Promise<string>;
  gitRevertCommit(hash: string): Promise<SkylineGitState>;
  gitHunks(path: string, staged: boolean): Promise<{ diff: string; hunks: SkylineGitHunk[] }>;
  gitApplyHunk(
    path: string,
    staged: boolean,
    index: number,
    signature: string,
    action: "stage" | "unstage" | "discard",
  ): Promise<SkylineGitState>;
  gitDiscardFile(path: string): Promise<SkylineGitState>;
  gitResolveConflict(path: string, strategy: "ours" | "theirs" | "mark"): Promise<SkylineGitState>;
  runFile(path: string): Promise<{ running: boolean }>;
  stopRun(): void;
  onRunOutput(callback: (output: string) => void): () => void;
  onRunExit(callback: (code: number | null) => void): () => void;
  startTerminal(): Promise<{ running: boolean }>;
  writeTerminal(data: string): void;
  stopTerminal(): void;
  setDirtyState(dirty: boolean): void;
  respondToCloseRequest(shouldClose: boolean): void;
  onCloseRequest(callback: () => void): () => void;
  onWorkspaceChange(callback: (paths: string[]) => void): () => void;
  onWorkspaceWatchError(callback: (message: string) => void): () => void;
  onTerminalData(callback: (data: string) => void): () => void;
  onTerminalExit(callback: (code: number | null) => void): () => void;
}

interface SkylineExtensionRuntimeEvent {
  type: string;
  extensionId: string;
  command?: string;
  title?: string;
  message?: string;
}

interface SkylineAgentMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_name?: string;
  tool_calls?: Array<{
    id?: string;
    type: "function";
    function: {
      name: string;
      arguments: string | Record<string, unknown>;
    };
  }>;
}

interface SkylineAgentEditProposal {
  kind?: "new-file";
  path: string;
  originalContent: string;
  content: string;
  expectedVersion?: string;
}

interface Window {
  skyline: SkylineBridge;
}

interface WorkerGlobalScope {
  MonacoEnvironment: {
    getWorker(moduleId: string, label: string): Worker;
  };
}
