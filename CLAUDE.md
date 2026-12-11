# CLAUDE.md

请先完整阅读根目录的 [AGENTS.md](./AGENTS.md) 与 [docs/使用说明书.md](./docs/使用说明书.md)，并严格遵守其中的全部流程与渲染铁律：

1. **新视频/新目录先出方案**：产出 `videos/<slug>.plan.md` 等用户确认后再写 `videos/<slug>.json`、构建和渲染。
2. **禁止直接 `node render.mjs --all`**：任何视觉/文案/动效改动，先输出改动点关键帧（`--still`）或单段样片（`--seg`）让用户确认后再出全片。
3. **成片确认后自动出发布套件**：执行 `node tools/publish.mjs --video <slug> --day <坚持天数>` 生成固定风格双比例封面与流量发布方案 `videos/<slug>.publish.md`。
4. **勿手改生成物**：`shots.json` 与 `content.json` 始终由 `python build.py --video <slug> --use-reps` 重新生成。
