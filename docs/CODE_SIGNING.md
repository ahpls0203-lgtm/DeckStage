# Code signing policy

**当前状态**　DeckStage 1.8.0-rc.1 的 Windows 安装包与便携包均未签名。项目目前未获得 SignPath Foundation 签名支持。校验值只能帮助核对文件内容，不能证明发布者身份。请以各版本的下载页和实际数字签名为准。

**Status** — The Windows installer and portable application in 1.8.0-rc.1 are unsigned. DeckStage does not currently receive SignPath Foundation signing support. The following attribution applies only to future releases signed through the program after approval.

> Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Roles and release process

| Role | Project member |
| --- | --- |
| Author and committer | [@ahpls0203-lgtm](https://github.com/ahpls0203-lgtm) |
| Reviewer for outside contributions | [@ahpls0203-lgtm](https://github.com/ahpls0203-lgtm) |
| Signing approver | [@ahpls0203-lgtm](https://github.com/ahpls0203-lgtm) |

1. Team members must use multi-factor authentication on GitHub and SignPath. The maintainer reviews outside contributions, including changes to dependencies, build scripts and workflows, before merging.
2. Candidates must be built from a reviewed commit of [this public repository](https://github.com/ahpls0203-lgtm/DeckStage) using [GitHub Actions](https://github.com/ahpls0203-lgtm/DeckStage/actions/workflows/windows.yml). The current workflow produces unsigned artifacts only.
3. Before enabling signing, restrict the signing configuration to project-owned release files with the product name DeckStage and matching product versions. Do not submit upstream executables or libraries for signing. Packages may contain third-party components under their own licenses.
4. The approver must check the source commit, build run, tests and artifact list and manually approve **each** signing request. Verify the signatures and generate fresh SHA-256 checksums for the final distributed files before publishing to [GitHub Releases](https://github.com/ahpls0203-lgtm/DeckStage/releases).

本项目由上表所列维护者审阅外部改动，并逐次人工审批签名。仅允许签署可追溯至公开源码的 DeckStage 自有发布文件。现有工作流只生成未签名的构建产物，不会自动发布。

[隐私政策 / Privacy policy](PRIVACY.md) · [SignPath Foundation terms](https://signpath.org/terms)
