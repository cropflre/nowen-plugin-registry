# Contributing extensions

1. Publish the `.nowen-plugin` package in your own GitHub Release.
2. Sign the raw 32-byte SHA-256 digest with your Publisher Ed25519 key.
3. Add or update your public key in `publishers/<publisher>.json`.
4. Add immutable metadata in `extensions/<plugin-id>.json`.
5. Run `npm test`, `npm run check`, and `npm run verify:artifacts`.
6. Open a pull request. Maintainers bump `registry/release.json` before merge.

Public Beta accepts V2 `sandbox-js` packages and V2.1 `declarative` packages. Declarative packages must require Nowen 1.6.0 or newer, request zero permissions, and contain no executable runtime code. A previously published `(plugin id, version)` coordinate may never change its URL, digest, signature, runtime, permissions or compatibility range.

Maintainer-reviewed `nowenlab` extensions marked `official` may also publish V2 `node-action` packages, signed by an active registered Publisher key. Community and Verified Node submissions remain rejected. Installation and execution still require the application's administrator-controlled `allowNodeRuntime` policy; publication does not enable it.

Publisher private keys and Registry private keys must never be committed, attached to issues, or pasted into pull requests.

## 弄文社区代签通道

作者可在 https://community.nowen.cn/plugins/submit 上传自包含的社区插件。社区管理员审核后，工作流 `community.yml` 每 10 分钟尝试取一个任务，也可手动调度。只有默认分支上的任务能运行。实际延迟受 GitHub 调度、队列和 Pages 缓存影响。

- 上线前为本仓库 Actions 和社区 Worker 配置相同的高熵 `PLUGIN_QUEUE_TOKEN`，先完成社区数据库迁移和 Worker 部署。
- 使用 `npm run keys:generate -- --name community` 离线生成专用 Ed25519 密钥，将私钥作为 Actions Secret `COMMUNITY_SIGNING_KEY` 保存并安全备份。首次发布自动登记对应公钥。禁止复用官方发布者或 Registry 根私钥。后续换钥先登记新公钥及其 ID（community- 加 SPKI PEM 的 SHA-256 前 16 位），保留历史公钥。
- 仓库应允许此工作流使用 GITHUB_TOKEN 写入 Release、更新 main 目录元数据并调度 deploy-pages.yml。保持现有 Pages 根签名密钥和环境保护，不要将根私钥传给社区 Worker。合并前检查分支保护和工作流权限。
- 校验器固定到工作流所列 Nowen Note 提交。仅安装该提交的后端依赖并禁用安装脚本。绝不安装投稿包依赖，也不执行投稿代码。升级校验器时需重新验证两种公开运行时。
- 已审批包重新核对摘要并通过安装校验后，以 community 身份签包、创建不可覆盖的 Release 资产、递增序号并推送。部署任务负责根签名。验证公开索引含正确版本和摘要后才回执。格式校验失败退回作者，发布或回执失败按原任务重试。
- 安装包和最多 3 张截图一同归档，每张截图不超过 300 KB。工作流从 Release 重新下载各文件并核对 SHA-256，重试时只补缺失文件。全部验证且签名目录生效后才发送归档成功标记。社区随后将公开下载切换到 Release，24 小时后清理 R2 临时文件。历史稿件缺少截图摘要时保留 R2 副本。
- 下架时原始条目存档为 .archive，签名目录移除整个插件，并发布覆盖此前所有版本的停用公告。已发布资产仍存在，客户端需要刷新目录才能收到公告。
