import { execFileSync } from "node:child_process";
import { readFile, writeFile, rename } from "node:fs/promises";
import { createRequire } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import { loadRegistry } from "./lib.mjs";
import { checkJob, digest, makePublication, withdrawal, confirmed } from "./community.mjs";

const jobPath = process.env.RUNNER_TEMP + "/submission.json";
const run = (command, ...args) => execFileSync(command, args, { stdio: "pipe" });
async function queue(path, body) {
  const response = await fetch("https://community.nowen.cn/api/registry/" + path, {
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + process.env.PLUGIN_QUEUE_TOKEN, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error("社区队列请求失败 " + response.status);
  return response;
}
const writeJson = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + "\n");
async function upload({ tag, file }, bytes) {
  const local = process.env.RUNNER_TEMP + "/" + file;
  await writeFile(local, bytes);
  // 重试只能复用相同字节，禁止覆盖线上文件。
  let assets;
  try {
    assets = JSON.parse(run("gh", "release", "view", tag, "--json", "assets").toString()).assets;
  } catch {}
  if (!assets)
    run(
      "gh",
      "release",
      "create",
      tag,
      local,
      "--latest=false",
      "--title",
      file,
      "--notes",
      "弄文社区审核通过的插件源码及安装包",
    );
  else if (!assets.some((asset) => asset.name === file)) run("gh", "release", "upload", tag, local);
  const remote = runDownload(tag, file);
  if (digest(remote) !== digest(bytes)) throw new Error("Release 文件与审核版本不一致");
}
function runDownload(tag, file) {
  return execFileSync("gh", ["release", "download", tag, "--pattern", file, "--output", "-"], {
    stdio: "pipe",
    maxBuffer: 5 * 1024 * 1024,
  });
}
async function processJob(job) {
  checkJob(job);
  let registry = await loadRegistry();
  const extensionPath = "extensions/" + job.pluginId + ".json";
  const previous = registry.extensions.find((e) => e.id === job.pluginId);
  const committed =
    job.status === "publishing"
      ? previous?.versions.some((v) => v.version === job.version && v.sha256 === job.digest)
      : !previous && registry.advisories.some((a) => a.id === "community-" + job.id);
  if (!committed) {
    let artifact, bytes;
    if (job.status === "publishing") {
      bytes = Buffer.from(await (await queue(job.id + "/package")).arrayBuffer());
      if (bytes.length > 4194304 || digest(bytes) !== job.digest) throw new Error("文件摘要不匹配");
      const require = createRequire(new URL("../.validator/backend/package.json", import.meta.url));
      require("tsx/cjs");
      const { validatePluginPackage } = require("./src/plugins/packageValidator.ts");
      let manifest;
      try {
        ({ manifest } = await validatePluginPackage(bytes));
      } catch {
        return "invalid";
      }
      artifact = makePublication(job, manifest, registry, process.env.COMMUNITY_SIGNING_KEY);
      if (artifact.registration) await writeJson("publishers/community.json", artifact.registration);
      await writeJson(extensionPath, artifact.extension);
    } else {
      const advisory = withdrawal(job, registry);
      await writeJson("advisories/" + advisory.id + ".json", advisory);
      await rename(extensionPath, "advisories/" + advisory.id + ".archive");
    }
    run("node", "scripts/bump-release.mjs");
    registry = await loadRegistry();
    if (artifact) await upload(artifact, bytes);
    run("git", "add", "extensions", "publishers", "advisories", "registry/release.json");
    run(
      "git",
      "-c",
      "user.name=github-actions[bot]",
      "-c",
      "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit",
      "-m",
      "feat(社区): " + (artifact ? "上架" : "撤销") + "已审核插件 " + job.pluginId + " " + job.version,
    );
    run("git", "push", "origin", "HEAD:main");
  }
  // GITHUB_TOKEN 推送不会触发 push 工作流，显式调度已有的根签名与 Pages 发布任务。
  for (let i = 0; i < 28; i++) {
    try {
      const index = await (
        await fetch(registry.root.indexUrl + "?sequence=" + registry.release.sequence, {
          signal: AbortSignal.timeout(10000),
        })
      ).json();
      if (confirmed(job, index, registry)) return "done";
    } catch {}
    if (i === 0) run("gh", "workflow", "run", "deploy-pages.yml", "--ref", "main");
    await wait(15000);
  }
  return "failed";
}

if (process.argv[2] === "poll") {
  const { job } = await (await queue("next")).json();
  if (job) {
    checkJob(job);
    await writeJson(jobPath, job);
    await writeFile(process.env.GITHUB_OUTPUT, "ready=true\n", { flag: "a" });
  }
} else {
  const job = JSON.parse(await readFile(jobPath, "utf8"));
  checkJob(job);
  let result = "failed";
  try {
    result = await processJob(job);
  } catch {
    console.error("发布失败，保留审核任务等待重试");
  }
  const { digest, status, attempts } = job;
  await queue(job.id + "/result", { result, digest, status, attempts });
  if (result === "failed") process.exitCode = 1;
}
