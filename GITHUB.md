# 发布到 GitHub

仓库已经准备好开源所需文件：

- `LICENSE` — MIT 许可证
- `README.md` — 项目介绍、功能、构建方式
- `NOTICE.md` — 第三方组件与素材声明
- `CONTRIBUTING.md` / `SECURITY.md`
- `.gitignore` — 排除构建产物、日志、密钥和大文件
- `.github/workflows/build.yml` — 推送 / PR / 标签自动构建 Windows 便携版
- `.github/ISSUE_TEMPLATE/` — Bug 与功能建议模板

## 方式一：网页上传

1. 仓库已创建：`123654789603/Pistil-Launcher`
2. 解压 `PistilLauncher-OpenSource-v1.0.0.zip`
3. 打开仓库网页，点 Add file → Upload files，把解压内容全部拖进去
4. 提交后 GitHub 会自动识别 README 和 Actions

## 方式二：命令行

```bash
git init
git add .
git commit -m "feat: initial open-source release"
git branch -M main
git remote add origin https://github.com/123654789603/Pistil-Launcher.git
git push -u origin main
```

## 发布版本

打标签即可让 Actions 自动生成 GitHub Release：

```bash
git tag v1.0.0
git push origin v1.0.0
```

## 注意

- 不要提交 `assets/music/`、`assets/fixmods/`、`assets/maps/`、`assets/terracotta/`、`dist/`、`node_modules/`
- 不要提交任何访问密钥、账号数据、日志
- 游戏素材、壁纸、音乐、SakuraFrp 名称等第三方内容不自动跟随 MIT，详见 `NOTICE.md`
- 源码压缩包已经排除上述大文件，可直接上传
