// Descriptions only. Building a stack never opens a volume or contacts a provider.
type Size = `${number} ${"MB" | "GB" | "TB"}`;
type Age = `${number}${"h" | "d"}`;
type Files = { kind: "files"; roots: readonly string[]; patterns: readonly string[] };
export type Folders = { kind: "folders" | "worktrees"; root: string; pattern: string };
type Target = { kind: "target"; name: string; provider: "iCloud" | "folder"; path: string };
export type ArchiveFile = Readonly<{ name: string; ageDays: number; pinned: boolean; kind?: "file" | "folder" }>;
type Archive = { from: Files; after: Age; to: Target; skip?: (file: ArchiveFile) => boolean };
export type Response =
  | { kind:"review"; label:string; detail:string; batch?:string }
  | { kind:"archive"; mode:"review"|"automatic"; files:readonly ("*.mov"|"*.mp4")[];
      after:Age; minimum?:Size; skip?:Archive["skip"] };
type Budget = { from: Folders; limit: Size; onOver?:Response };
type Disk = {
  kind: "disk"; name: string; path: string; keepFree: Size;
  archive(name: string, policy: Archive): Declaration<ArchiveRule>;
  budget(name: string, policy: Budget | { path: string; limit: Size; onOver?:Response }): Declaration<BudgetRule>;
};
type ArchiveRule = Archive & { kind: "archive"; name: string; disk: Disk };
export type BudgetRule = Budget & { kind: "budget"; name: string; disk: Disk };
type Resource = Target | Disk | ArchiveRule | BudgetRule;
type Declaration<T extends Resource> = Generator<Resource, T, void>;

function* declare<T extends Resource>(resource: T): Declaration<T> {
  yield resource;
  return resource;
}

export function bytes(size: Size) {
  const [amount, unit] = size.split(" ");
  const result = Number(amount) * (unit === "TB" ? 1e12 : unit === "GB" ? 1e9 : 1e6);
  if (!/^\d+(\.\d+)? (MB|GB|TB)$/.test(size) || result <= 0 || !Number.isSafeInteger(result))
    throw new Error(`Invalid size: ${size}`);
  return result;
}

export function duration(age: Age) {
  const ms = Number(age.slice(0, -1)) * (age.endsWith("d") ? 86_400_000 : 3_600_000);
  if (!/^\d+[dh]$/.test(age) || ms <= 0 || !Number.isSafeInteger(ms))
    throw new Error(`Invalid age: ${age}`);
  return ms;
}

function relative(pattern: string) {
  const parts = pattern.split("/");
  if (parts.length > 12 || parts.some(p => !p || p === "." || p === ".." || p.includes("**")))
    throw new Error(`Expected a bounded relative path, received: ${pattern}`);
  return pattern;
}

function source(path: string) {
  const parts = path.split("/");
  const first = parts.findIndex(p => /[*?[\]{}()]/.test(p));
  const index = first < 0 ? parts.length - 1 : first;
  if (!(path.startsWith("~/") || path.startsWith("/")) || parts.includes("..") || index < 1)
    throw new Error(`Expected an absolute folder or ~/ path: ${path}`);
  return Local.folders(parts.slice(0,index).join("/") || "/", parts.slice(index).join("/"));
}

export const Local = {
  Disk(name: string, { path = "~", keepFree }: { path?: string; keepFree: Size }) {
    bytes(keepFree);
    const disk: Disk = {
      kind: "disk", name, path, keepFree,
      archive(name, policy) {
        duration(policy.after);
        return declare<ArchiveRule>({ ...policy, kind: "archive", name, disk });
      },
      budget(name, policy) {
        bytes(policy.limit);
        const from = "path" in policy ? source(policy.path) : policy.from;
        return declare<BudgetRule>({ from, limit: policy.limit, onOver:policy.onOver, kind: "budget", name, disk });
      },
    };
    return declare(disk);
  },
  Folder(name: string, { path }: { path: string }) {
    return declare<Target>({ kind: "target", provider: "folder", name, path });
  },
  files(roots: readonly string[], patterns: readonly string[]): Files {
    if (!roots.length || !patterns.length || patterns.some(p => !p || p.includes("/")))
      throw new Error("File rules need source folders and filename patterns.");
    return { kind: "files", roots, patterns };
  },
  folders(root: string, pattern: string): Folders {
    return { kind: "folders", root, pattern: relative(pattern) };
  },
};

export const Apple = {
  iCloud(name: string, { folder }: { folder: string }) {
    return declare<Target>({ kind: "target", provider: "iCloud", name, path: relative(folder) });
  },
};

export const Git = {
  worktrees(root: string, pattern: string): Folders {
    return { kind: "worktrees", root, pattern: relative(pattern) };
  },
};

export const Room = {
  Stack(name: string, build: () => Generator<Resource, unknown, void>) {
    const resources = Array.from(build());
    const seen = new Map<string, Resource>();
    for (const r of resources) {
      if (!r.name.trim() || seen.has(r.name)) throw new Error(`Empty or duplicate resource: ${r.name}`);
      if ("disk" in r && seen.get(r.disk.name) !== r.disk)
        throw new Error(`Declare the disk before ${r.name}`);
      if (r.kind === "archive" && seen.get(r.to.name) !== r.to)
        throw new Error(`Declare the destination before ${r.name}`);
      seen.set(r.name, r);
    }
    return { name, resources };
  },
};

export type Stack = ReturnType<typeof Room.Stack>;
