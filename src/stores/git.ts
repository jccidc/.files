import { create } from 'zustand';
import { latestTask } from '../utils/latestTask';
import {
  gitRepoInfo,
  gitStatus,
  gitStage,
  gitUnstage,
  gitCommit,
  gitLog,
  gitDiff,
  gitBranches,
  gitDiscard,
  gitPush,
  gitPull,
  gitCheckout,
  gitClone,
} from '../api/git';
import type {
  GitRepoInfo,
  GitFileStatus,
  GitLogEntry,
  GitDiffResult,
  GitBranch,
} from '../api/git';

interface GitState {
  // Repo state
  repoInfo: GitRepoInfo | null;
  files: GitFileStatus[];
  branches: GitBranch[];
  log: GitLogEntry[];
  diff: GitDiffResult | null;
  diffStaged: boolean;
  loading: boolean;
  error: string | null;
  commitMessage: string;

  // Actions
  checkRepo: (path: string) => Promise<void>;
  refreshStatus: (path: string) => Promise<void>;
  refreshBranches: (path: string) => Promise<void>;
  refreshLog: (path: string) => Promise<void>;
  loadDiff: (path: string, staged: boolean) => Promise<void>;
  stage: (path: string, files: string[]) => Promise<void>;
  unstage: (path: string, files: string[]) => Promise<void>;
  commit: (path: string) => Promise<string | null>;
  discard: (path: string, files: string[]) => Promise<void>;
  push: (path: string) => Promise<string | null>;
  pull: (path: string) => Promise<string | null>;
  checkout: (path: string, branch: string) => Promise<string | null>;
  clone: (url: string, targetDir: string) => Promise<string | null>;
  setCommitMessage: (msg: string) => void;
}

export const useGitStore = create<GitState>((set, get) => {
  let repoVersion = 0;
  let branchesVersion = 0;
  let logVersion = 0;
  let diffVersion = 0;
  const readRepo = latestTask(async (request: { path: string; version: number }, isCurrent) => {
    try {
      const info = await gitRepoInfo(request.path);
      if (!isCurrent() || request.version !== repoVersion) return;
      set({ repoInfo: info, error: null });
      if (info.is_repo && info.root) void get().refreshStatus(info.root);
    } catch (e) {
      if (isCurrent() && request.version === repoVersion) set({ repoInfo: null, error: String(e) });
    }
  });
  const readStatus = latestTask(async (request: { path: string; version: number }, isCurrent) => {
    try {
      const result = await gitStatus(request.path);
      if (!isCurrent() || request.version !== repoVersion || get().repoInfo?.root !== request.path) return;
      set({
        files: result.files,
        repoInfo: { is_repo: true, root: request.path, branch: result.branch,
          ahead: result.ahead, behind: result.behind, has_remote: result.has_remote },
        loading: false, error: null,
      });
    } catch (e) {
      if (isCurrent() && request.version === repoVersion) set({ error: String(e), loading: false });
    }
  });
  return ({
  repoInfo: null,
  files: [],
  branches: [],
  log: [],
  diff: null,
  diffStaged: false,
  loading: false,
  error: null,
  commitMessage: '',

  checkRepo: async (path) => {
    const version = ++repoVersion;
    set({ repoInfo: null, files: [], branches: [], log: [], diff: null, loading: false, error: null });
    await readRepo({ path, version });
  },

  refreshStatus: async (path) => {
    if (get().repoInfo?.root !== path) return;
    set({ loading: true });
    await readStatus({ path, version: repoVersion });
  },

  refreshBranches: async (path) => {
    const context = repoVersion;
    const request = ++branchesVersion;
    try {
      const branches = await gitBranches(path);
      if (context !== repoVersion || request !== branchesVersion) return;
      set({ branches });
    } catch {}
  },

  refreshLog: async (path) => {
    const context = repoVersion;
    const request = ++logVersion;
    try {
      const log = await gitLog(path, 50);
      if (context !== repoVersion || request !== logVersion) return;
      set({ log });
    } catch {}
  },

  loadDiff: async (path, staged) => {
    const context = repoVersion;
    const request = ++diffVersion;
    try {
      const diff = await gitDiff(path, staged);
      if (context !== repoVersion || request !== diffVersion) return;
      set({ diff, diffStaged: staged });
    } catch {
      if (context === repoVersion && request === diffVersion) set({ diff: null });
    }
  },

  stage: async (path, files) => {
    try {
      await gitStage(path, files);
      get().refreshStatus(path);
    } catch (e) {
      set({ error: String(e) });
    }
  },

  unstage: async (path, files) => {
    try {
      await gitUnstage(path, files);
      get().refreshStatus(path);
    } catch (e) {
      set({ error: String(e) });
    }
  },

  commit: async (path) => {
    const msg = get().commitMessage.trim();
    if (!msg) {
      set({ error: 'Commit message is required' });
      return null;
    }
    try {
      const oid = await gitCommit(path, msg);
      set({ commitMessage: '', error: null });
      get().refreshStatus(path);
      get().refreshLog(path);
      return oid;
    } catch (e) {
      set({ error: String(e) });
      return null;
    }
  },

  discard: async (path, files) => {
    try {
      await gitDiscard(path, files);
      get().refreshStatus(path);
    } catch (e) {
      set({ error: String(e) });
    }
  },

  push: async (path) => {
    set({ loading: true, error: null });
    try {
      const result = await gitPush(path);
      get().refreshStatus(path);
      set({ loading: false });
      return result;
    } catch (e) {
      set({ error: String(e), loading: false });
      return null;
    }
  },

  pull: async (path) => {
    set({ loading: true, error: null });
    try {
      const result = await gitPull(path);
      get().refreshStatus(path);
      set({ loading: false });
      return result;
    } catch (e) {
      set({ error: String(e), loading: false });
      return null;
    }
  },

  checkout: async (path, branch) => {
    set({ loading: true, error: null });
    try {
      const result = await gitCheckout(path, branch);
      get().refreshStatus(path);
      get().refreshBranches(path);
      set({ loading: false });
      return result;
    } catch (e) {
      set({ error: String(e), loading: false });
      return null;
    }
  },

  clone: async (url, targetDir) => {
    set({ loading: true, error: null });
    try {
      const result = await gitClone(url, targetDir);
      set({ loading: false });
      return result;
    } catch (e) {
      set({ error: String(e), loading: false });
      return null;
    }
  },

  setCommitMessage: (msg) => set({ commitMessage: msg }),
  });
});
