import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT = process.env.GIT_PATH ?? "/usr/bin/git";

function exec(cmd: string, args: string[], opts: { cwd: string }) {
  return execFileAsync(GIT, args, opts);
}

export async function getCommitHash(repoPath: string): Promise<string> {
  const { stdout } = await exec("git", ["rev-parse", "HEAD"], {
    cwd: repoPath,
  });
  return stdout.trim();
}

export interface ChangedFiles {
  added: string[];
  modified: string[];
  deleted: string[];
}

export async function getChangedFiles(
  repoPath: string,
  sinceCommit: string,
): Promise<ChangedFiles> {
  const { stdout } = await exec(
    "git",
    ["diff", "--name-status", sinceCommit, "HEAD"],
    { cwd: repoPath },
  );

  const result: ChangedFiles = { added: [], modified: [], deleted: [] };

  for (const line of stdout.trim().split("\n")) {
    if (!line) continue;
    const [status, ...fileParts] = line.split("\t");
    const file = fileParts.join("\t"); // Handle filenames with tabs (unlikely but safe)

    switch (status?.[0]) {
      case "A":
        result.added.push(file);
        break;
      case "M":
        result.modified.push(file);
        break;
      case "D":
        result.deleted.push(file);
        break;
      case "R":
        // Renamed: old name is deleted, new name (fileParts[1]) is added
        result.deleted.push(file);
        if (fileParts[1]) result.added.push(fileParts[1]);
        break;
    }
  }

  return result;
}

export async function getTrackedFiles(repoPath: string): Promise<string[]> {
  const { stdout } = await exec("git", ["ls-files"], { cwd: repoPath });
  return stdout.trim().split("\n").filter(Boolean);
}
