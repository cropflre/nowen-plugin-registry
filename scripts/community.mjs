import { createHash, createPublicKey, createPrivateKey, sign } from "node:crypto";
import { verifySignedDocument, validatePublicRuntime, ID_PATTERN } from "./lib.mjs";

const publisher = "community";
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function checkJob(job) {
  if (
    !/^[a-f0-9-]{36}$/.test(job.id) ||
    !ID_PATTERN.test(job.pluginId) ||
    !/^community\.u[a-f0-9]{16}\./.test(job.pluginId) ||
    job.pluginId.length > 150 ||
    !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(job.version) ||
    !/^[a-f0-9]{64}$/.test(job.digest) ||
    !["publishing", "removing"].includes(job.status)
  )
    throw new Error("投稿任务格式无效");
}

export function makePublication(job, manifest, registry, secret) {
  checkJob(job);
  if (
    job.status !== "publishing" ||
    manifest.id !== job.pluginId ||
    manifest.version !== job.version ||
    manifest.publisher !== publisher ||
    manifest.runtime !== job.runtime ||
    JSON.stringify(manifest.permissions) !== JSON.stringify(job.permissions)
  )
    throw new Error("审核信息与安装包不一致");
  const key = createPrivateKey(secret);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("需要社区专用 Ed25519 密钥");
  const publicKey = createPublicKey(key).export({ type: "spki", format: "pem" }).toString();
  if (publicKey === registry.root.publicKey) throw new Error("禁止使用根密钥代签");
  const keys = registry.publishers.filter((k) => k.publisher === publisher);
  if (registry.publishers.some((k) => k.publisher !== publisher && k.publicKey === publicKey))
    throw new Error("不能复用其他发布者的密钥");
  const keyId = "community-" + digest(publicKey).slice(0, 16);
  if (
    keys.length &&
    !keys.some(
      (k) =>
        k.publicKey === publicKey &&
        k.keyId === keyId &&
        k.state === "active" &&
        Date.parse(k.validFrom) <= Date.now() &&
        Date.parse(k.validUntil) > Date.now(),
    )
  )
    throw new Error("社区签名密钥不可用");
  const previous = registry.extensions.find((e) => e.id === manifest.id);
  if (
    previous &&
    (previous.publisher !== publisher ||
      previous.trustLevel !== "community" ||
      previous.versions.some((v) => v.version.localeCompare(job.version, "en", { numeric: true }) >= 0))
  )
    throw new Error("不可替换已发布版本");
  if (
    registry.advisories.some(
      (a) =>
        a.pluginId === job.pluginId &&
        a.id.startsWith("community-") &&
        a.affectedVersionRange.slice(2).localeCompare(job.version, "en", { numeric: true }) >= 0,
    )
  )
    throw new Error("不可恢复已撤销版本");
  const tag = "plugin-" + job.id;
  const file = manifest.id + "-" + job.version + ".nowen-plugin";
  const version = {
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    runtime: manifest.runtime,
    nowen: manifest.engines.nowen,
    permissions: manifest.permissions,
    permissionConfig: manifest.permissionConfig,
    platforms: manifest.platforms,
    runtimePlatform: manifest.runtimePlatform,
    uiPlatform: manifest.uiPlatform,
    artifactUrl: "https://github.com/cropflre/nowen-plugin-registry/releases/download/" + tag + "/" + file,
    sha256: job.digest,
    publisherKeyId: keyId,
    signature: sign(null, Buffer.from(job.digest, "hex"), key).toString("base64"),
    publishedAt: new Date().toISOString(),
  };
  validatePublicRuntime(version, job.pluginId);
  const extension = {
    id: manifest.id,
    publisher,
    name: manifest.name,
    author: job.author,
    description: manifest.description,
    category: job.category,
    license: manifest.license,
    repository: manifest.repository,
    trustLevel: "community",
    keywords: manifest.keywords,
    versions: [version, ...(previous?.versions || [])],
  };
  const registration = keys.length
    ? null
    : {
        publisher,
        name: "弄文社区代签",
        keys: [
          {
            keyId,
            state: "active",
            publicKey,
            validFrom: new Date(Date.now() - 60000).toISOString(),
            validUntil: registry.root.validUntil,
          },
        ],
      };
  return { extension, registration, tag, file };
}

export function withdrawal(job, registry) {
  checkJob(job);
  const target = registry.extensions.find((e) => e.id === job.pluginId);
  if (
    job.status !== "removing" ||
    target?.publisher !== publisher ||
    target.trustLevel !== "community" ||
    target.versions[0].sha256 !== job.digest ||
    target.versions[0].version !== job.version
  )
    throw new Error("下架目标不匹配");
  return {
    id: "community-" + job.id,
    sequence: registry.release.sequence + 1,
    pluginId: job.pluginId,
    affectedVersionRange: "<=" + job.version,
    severity: "critical",
    action: "disable",
    threatState: "revoked",
    state: "active",
    replaces: null,
    title: "社区已撤销该插件，请停止使用",
    issuedAt: new Date().toISOString(),
    expiresAt: registry.root.validUntil,
  };
}

export function confirmed(job, index, registry) {
  if (
    index.signerKeyId !== registry.root.keyId ||
    !verifySignedDocument(index, registry.root.publicKey) ||
    !(Date.parse(index.expiresAt) > Date.now()) ||
    !(index.sequence >= registry.release.sequence)
  )
    return false;
  const item = index.extensions.find((e) => e.id === job.pluginId);
  return job.status === "publishing"
    ? item?.versions.some((v) => v.version === job.version && v.sha256 === job.digest) === true
    : !item &&
        index.advisories.some(
          (a) =>
            a.id === "community-" + job.id &&
            a.pluginId === job.pluginId &&
            a.action === "disable" &&
            a.state === "active" &&
            verifySignedDocument(a, registry.root.publicKey),
        );
}

// 截图文件名完全由位置和白名单 MIME 生成，不能由作者提供路径。
export function releaseScreens(job) {
  if (!Array.isArray(job.imageDigests)) return null;
  if (!Array.isArray(job.images) || job.images.length > 3 || job.images.length !== job.imageDigests.length)
    throw new Error("审核截图数量不一致");
  return job.images.map((type, index) => {
    if (!["image/png", "image/jpeg", "image/webp"].includes(type) || !/^[0-9a-f]{64}$/.test(job.imageDigests[index]))
      throw new Error("审核截图格式无效");
    return { file: "screen-" + index + "." + type.slice(6), hash: job.imageDigests[index] };
  });
}
